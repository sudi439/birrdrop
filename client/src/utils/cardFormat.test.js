import test from "node:test";
import assert from "node:assert/strict";
import {
  formatCardDisplay,
  formatOrderDisplayName,
  getCardStockState,
  isCardOutOfStock,
  isRecentlyAdded,
  sortOutOfStockLast
} from "./cardFormat.js";
import {
  buildCategoryRows,
  buildGroupedCatalog,
  buildGroupedShelfForFilter,
  buildPopularGroupedShelf,
  classifyProductGroup,
  groupPdpOptions,
  resolveProductCategorySlug,
  STOREFRONT_CATEGORIES
} from "./catalogGroups.js";
import {
  buildCanonicalTargetAccount,
  buildUidCompositeKey,
  detectGenshinServer,
  getGameUidConfig,
  sanitizeZoneId,
  validateUidInputs
} from "./gameUidConfig.js";
import { computeTelegramSafeArea, hasTelegramBackButton, isTelegramMiniApp } from "./telegram.js";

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

test("3. Stock badge rule: show only 1..10, hide > 10, always show Out of Stock for 0 or manualOutOfStock", () => {
  assert.equal(getCardStockState({ availableStock: 0 }).badgeText, "Out of Stock");
  assert.equal(
    getCardStockState({ availableStock: 25, inStock: true, manualOutOfStock: true }).badgeText,
    "Out of Stock"
  );
  assert.equal(
    isCardOutOfStock(
      { availableStock: 25, inStock: true },
      { id: "pkg-1", stock: 20, inStock: true, manualOutOfStock: true }
    ),
    true
  );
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
  assert.equal(pubg.options[0].primary, "60 UC");
  assert.equal(pubg.options[0].metaLabel, "UID Top-Up");
  assert.equal(pubg.options[0].label, "60 UC · UID Top-Up");
  assert.equal(pubg.options[1].primary, "325 UC");
  assert.equal(pubg.options[1].label, "325 UC · UID Top-Up");
  assert.equal(pubg.options[2].outOfStock, true);
  assert.equal(pubg.options[2].primary, "Weekly Deal Pack 1");
  assert.equal(pubg.options[2].label, "Weekly Deal Pack 1 · UID Top-Up");

  const gemini = groups.find((g) => g.groupKey === "gemini-ai");
  assert.ok(gemini);
  assert.equal(gemini.fromPriceEtb, 433);
  assert.equal(gemini.options[0].label, "Plus · 1 Year · Redeem Link");
  assert.equal(gemini.options[1].label, "Pro · 3 Months · Redeem Code");

  const val = groups.find((g) => g.groupKey === "valorant-gift-card");
  assert.equal(val.options[0].label, "1000 VP · Gift Card Code · Bahrain");

  // Popular shelf caps at 8, keeps OOS products visible (instead of filtering them out), and sorts OOS last
  const popular = buildPopularGroupedShelf(groups, 8);
  assert.ok(popular.length <= 8);
  assert.ok(popular.some((g) => g.groupKey === "blood-strike-topup" && g.allOutOfStock));
  assert.equal(popular[popular.length - 1].groupKey, "blood-strike-topup");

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

test("6. Game option deduplication, tier priority (Auto > Manual > Reserve), clean labels, and PDP section grouping", () => {
  const pubgProducts = [
    {
      id: "pubg-auto",
      name: "PUBG Mobile (Auto)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 20,
      packages: [
        { id: "a-325", label: "325 UC", priceEtb: 1090, stock: 0 }, // OOS Auto loses to in-stock Manual
        { id: "a-wdp", label: "Weekly Deal Pack 1", priceEtb: 216, stock: 10 },
        { id: "a-prime", label: "Prime (1 Year)", priceEtb: 2400, stock: 10 }
      ]
    },
    {
      id: "pubg-manual",
      name: "PUBG Mobile (Manual)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 50,
      packages: [
        { id: "m-325", label: "325 UC", priceEtb: 1107, stock: 50 },
        { id: "m-660", label: "660 UC", priceEtb: 2214, stock: 50 },
        { id: "m-1800", label: "1800 UC", priceEtb: 5500, stock: 50 },
        { id: "m-3850", label: "3850 UC", priceEtb: 11000, stock: 50 },
        { id: "m-8100", label: "8100 UC", priceEtb: 22000, stock: 50 },
        { id: "m-wow", label: "1000 WOW Coins", priceEtb: 450, stock: 20 }
      ]
    },
    {
      id: "pubg-reserve",
      name: "PUBG Mobile (Reserve)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 50,
      packages: [
        { id: "r-60", label: "60 UC", priceEtb: 221, stock: 50 }, // Only in Reserve -> MUST stay
        { id: "r-325", label: "325 UC", priceEtb: 1105, stock: 50 }, // Loses to Manual despite cheaper
        { id: "r-660", label: "660 UC", priceEtb: 2210, stock: 50 },
        { id: "r-1800", label: "1800 UC", priceEtb: 5490, stock: 50 },
        { id: "r-3850", label: "3850 UC", priceEtb: 10990, stock: 50 },
        { id: "r-8100", label: "8100 UC", priceEtb: 21990, stock: 50 }
      ]
    },
    {
      id: "mlbb-global",
      name: "Mobile Legends (Global)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 30,
      packages: [
        { id: "ml-g-86", label: "86 Diamonds", priceEtb: 310, stock: 30 },
        { id: "ml-g-172", label: "172 Diamonds", priceEtb: 610, stock: 30 }
      ]
    },
    {
      id: "mlbb-exclusive",
      name: "Mobile Legends (Exclusive)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 30,
      packages: [
        { id: "ml-e-86", label: "86 Diamonds", priceEtb: 295, stock: 30 } // Exclusive loses to Global
      ]
    },
    {
      id: "mlbb-special",
      name: "Mobile Legends (Special)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      availableStock: 30,
      packages: [
        { id: "ml-s-86", label: "86 Diamonds", priceEtb: 305, stock: 30 } // Special loses to Global
      ]
    }
  ];

  const groups = buildGroupedCatalog(pubgProducts);
  const pubg = groups.find((g) => g.groupKey === "pubg-mobile-topup");
  assert.ok(pubg);

  // 6 UC amounts (60, 325, 660, 1800, 3850, 8100) + 2 passes (Weekly Deal Pack 1, Prime) + 1 WOW Coins = 9 total
  assert.equal(pubg.optionCount, 9);
  assert.equal(pubg.options.length, 9);
  assert.equal(pubg.fromPriceEtb, 216); // Weekly Deal Pack 1 (cheapest in-stock)

  const byPrimary = new Map(pubg.options.map((o) => [o.primary, o]));
  assert.equal(byPrimary.get("60 UC")?.productId, "pubg-reserve");
  assert.equal(byPrimary.get("325 UC")?.productId, "pubg-manual");
  assert.equal(byPrimary.get("660 UC")?.productId, "pubg-manual");
  assert.equal(byPrimary.get("1800 UC")?.productId, "pubg-manual");
  assert.equal(byPrimary.get("3850 UC")?.productId, "pubg-manual");
  assert.equal(byPrimary.get("8100 UC")?.productId, "pubg-manual");

  // Zero supplier jargon in primary or metaLabel
  for (const opt of pubg.options) {
    assert.ok(!/\b(manual|queued|reserve|standard)\b/i.test(opt.primary), `jargon in primary: ${opt.primary}`);
    assert.ok(!/\b(manual|queued|reserve|standard)\b/i.test(opt.metaLabel), `jargon in metaLabel: ${opt.metaLabel}`);
  }

  // Section grouping on PUBG PDP: UC Top-Up (sorted 60..8100), Passes & Deals, WOW Coins
  const sections = groupPdpOptions(pubg.options, { categoryId: pubg.categoryId, title: pubg.title });
  assert.deepEqual(
    sections.map((s) => s.title),
    ["UC Top-Up", "Passes & Deals", "WOW Coins"]
  );
  assert.deepEqual(
    sections[0].options.map((o) => o.primary),
    ["60 UC", "325 UC", "660 UC", "1800 UC", "3850 UC", "8100 UC"]
  );

  // Mobile Legends deduplicates 86 Diamonds -> Global wins, and single-section has title: null
  const mlbb = groups.find((g) => g.groupKey === "mobile-legends-topup");
  assert.ok(mlbb);
  assert.equal(mlbb.optionCount, 2);
  assert.equal(mlbb.options.find((o) => o.primary === "86 Diamonds")?.productId, "mlbb-global");
  const mlSections = groupPdpOptions(mlbb.options, { categoryId: mlbb.categoryId, title: mlbb.title });
  assert.equal(mlSections.length, 1);
  assert.equal(mlSections[0].title, null);
});

test("7. Redundant game gift cards are hidden on storefront while other gift cards stay visible, and multiple WOW Coins tiers sort low-to-high", () => {
  const sample = [
    {
      id: "pubg-gift",
      name: "PUBG Mobile Gift Code",
      category: "Game Passes",
      deliveryType: "Instant Code",
      availableStock: 10,
      packages: [{ id: "pg-1", label: "60 UC", priceEtb: 220, stock: 10 }]
    },
    {
      id: "ff-gift",
      name: "Free Fire Gift Card",
      category: "Game Passes",
      deliveryType: "Instant Code",
      availableStock: 10,
      packages: [{ id: "fg-1", label: "100 Diamonds", priceEtb: 200, stock: 10 }]
    },
    {
      id: "mlbb-gift",
      name: "Mobile Legends Voucher (Global)",
      category: "Game Passes",
      deliveryType: "Instant Code",
      availableStock: 10,
      packages: [{ id: "mg-1", label: "86 Diamonds", priceEtb: 300, stock: 10 }]
    },
    {
      id: "roblox-gift",
      name: "Roblox Gift Card",
      category: "Game Passes",
      deliveryType: "Instant Code",
      availableStock: 15,
      packages: [{ id: "rb-1", label: "$10 USD", priceEtb: 2200, stock: 15 }]
    },
    {
      id: "pubg-wow-multi",
      name: "PUBG Mobile (Manual)",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      availableStock: 50,
      packages: [
        { id: "uc-60", label: "60 UC", priceEtb: 220, stock: 50 },
        { id: "wow-1000", label: "1000 WOW Coins", priceEtb: 900, stock: 20 },
        { id: "wow-325", label: "325 WOW Coins", priceEtb: 310, stock: 20 },
        { id: "wow-660", label: "660 WOW Coins", priceEtb: 600, stock: 20 }
      ]
    }
  ];

  const groups = buildGroupedCatalog(sample);
  assert.equal(groups.find((g) => g.groupKey === "pubg-mobile-gift-card"), undefined);
  assert.equal(groups.find((g) => g.groupKey === "free-fire-gift-card"), undefined);
  assert.equal(groups.find((g) => g.groupKey === "mobile-legends-gift-card"), undefined);
  assert.ok(groups.find((g) => g.groupKey === "roblox-gift-card"));

  const pubg = groups.find((g) => g.groupKey === "pubg-mobile-topup");
  assert.ok(pubg);
  const sections = groupPdpOptions(pubg.options, { categoryId: pubg.categoryId, title: pubg.title });
  const wowSection = sections.find((s) => s.title === "WOW Coins");
  assert.ok(wowSection);
  assert.deepEqual(
    wowSection.options.map((o) => o.primary),
    ["325 WOW Coins", "660 WOW Coins", "1000 WOW Coins"]
  );
});

test("8. Per-game UID configs, Genshin server auto-detect, Zone ID sanitization, and composite key invalidation", () => {
  // PUBG Mobile
  const pubgCfg = getGameUidConfig({ id: "pubg-uc", name: "PUBG Mobile (Manual)" });
  assert.equal(pubgCfg.mode, "single");
  assert.equal(pubgCfg.primaryLabel, "Character ID");
  assert.equal(validateUidInputs(pubgCfg, "12345", "", "").ok, false);
  assert.equal(validateUidInputs(pubgCfg, " 5123456789 ", "", "").ok, true);

  // Free Fire
  const ffCfg = getGameUidConfig({ id: "ff-diamonds", name: "Free Fire (MENA)" });
  assert.equal(ffCfg.mode, "single");
  assert.equal(ffCfg.primaryLabel, "Player UID");
  assert.equal(validateUidInputs(ffCfg, "2481920341", "", "").ok, true);

  // Mobile Legends (User ID + Zone ID, strips parentheses)
  const mlCfg = getGameUidConfig({ id: "mlbb-global", name: "Mobile Legends (Global)" });
  assert.equal(mlCfg.mode, "uid_zone");
  assert.equal(sanitizeZoneId("(1234)"), "1234");
  assert.equal(validateUidInputs(mlCfg, "123456789", "(1234)", "").ok, true);
  assert.equal(validateUidInputs(mlCfg, "123456789", "12", "").ok, false);
  assert.equal(buildCanonicalTargetAccount(mlCfg, "123456789", "(1234)", ""), "123456789 (1234)");
  assert.notEqual(
    buildUidCompositeKey(mlCfg, "123456789", "1234", ""),
    buildUidCompositeKey(mlCfg, "123456789", "1235", "")
  );

  // Genshin Impact (UID + Server + prefix auto-detection)
  const giCfg = getGameUidConfig({ id: "genshin-impact", name: "Genshin Impact (Global)" });
  assert.equal(giCfg.mode, "uid_server");
  assert.equal(detectGenshinServer("601234567"), "America");
  assert.equal(detectGenshinServer("701234567"), "Europe");
  assert.equal(detectGenshinServer("801234567"), "Asia");
  assert.equal(detectGenshinServer("1801234567"), "Asia");
  assert.equal(detectGenshinServer("901234567"), "TW, HK, MO");
  assert.equal(validateUidInputs(giCfg, "701234567", "", "Europe").ok, true);
  assert.equal(validateUidInputs(giCfg, "70123456", "", "Europe").ok, false);
  assert.equal(buildCanonicalTargetAccount(giCfg, "701234567", "", "Europe"), "701234567 (Europe)");
  assert.notEqual(
    buildUidCompositeKey(giCfg, "701234567", "", "Europe"),
    buildUidCompositeKey(giCfg, "701234567", "", "Asia")
  );

  // Blood Strike (single User ID)
  const bsCfg = getGameUidConfig({ id: "blood-strike", name: "Blood Strike (Global)" });
  assert.equal(bsCfg.mode, "single");
  assert.equal(bsCfg.primaryLabel, "User ID");
  assert.equal(validateUidInputs(bsCfg, "1234567890", "", "").ok, true);
});

test("9. Grouped catalog keeps ALL OOS products visible (no 24h auto-hide) and includes 8 Ball Pool & PUBG New State cleanly", () => {
  const now = Date.parse("2026-12-21T20:00:00Z");
  const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  const thirtyHoursAgo = new Date(now - 30 * 60 * 60 * 1000).toISOString();

  const groups = buildGroupedCatalog([
    {
      id: "grace-item",
      name: "Spotify Premium 3 Months",
      category: "Subscriptions",
      availableStock: 0,
      inStock: false,
      outOfStockSince: twoHoursAgo,
      packages: [{ id: "g-1", label: "3 Months", priceEtb: 373, stock: 0, inStock: false, outOfStockSince: twoHoursAgo }]
    },
    {
      id: "expired-item",
      name: "Crunchyroll 1 Month Link",
      category: "Subscriptions",
      availableStock: 0,
      inStock: false,
      autoHidden: true,
      outOfStockSince: thirtyHoursAgo,
      packages: [{ id: "e-1", label: "1 Month", priceEtb: 208, stock: 0, inStock: false, autoHidden: true, outOfStockSince: thirtyHoursAgo }]
    },
    {
      id: "8-ball-pool",
      name: "8 Ball Pool",
      category: "Game Currencies",
      fazercardsKind: "topup",
      fazercardsCategoryId: "8_ball_pool",
      deliveryType: "UID Top-Up",
      availableStock: 50,
      inStock: true,
      packages: [{ id: "8bp-1", label: "50 Cash", priceEtb: 400, stock: 50, inStock: true }]
    },
    {
      id: "pubg-new-state",
      name: "PUBG: New State",
      category: "Game Currencies",
      fazercardsKind: "topup",
      fazercardsCategoryId: "pubg_new_state",
      deliveryType: "UID Top-Up",
      availableStock: 50,
      inStock: true,
      packages: [{ id: "ns-1", label: "300 NC", priceEtb: 350, stock: 50, inStock: true }]
    }
  ]);

  assert.ok(groups.find((g) => g.groupKey === "spotify-sub"), "Recent OOS product stays visible");
  const crunchy = groups.find((g) => g.groupKey === "crunchyroll-sub");
  assert.ok(crunchy, "24h+ OOS product stays visible on storefront (auto-hide disabled)");
  assert.equal(crunchy.allOutOfStock, true);

  const eightBall = groups.find((g) => g.groupKey === "8-ball-pool-topup");
  assert.ok(eightBall, "8 Ball Pool appears in Game Top-Ups");
  assert.equal(eightBall.categoryId, "game-topups");
  assert.equal(eightBall.title, "8 Ball Pool");

  const newState = groups.find((g) => g.groupKey === "pubg-new-state-topup");
  assert.ok(newState, "PUBG: New State gets its own card and does not collide with PUBG Mobile");
  assert.equal(groups.find((g) => g.groupKey === "pubg-mobile-topup"), undefined);
});

test("10. isTelegramMiniApp detects real Telegram WebView vs standalone web browser accurately", () => {
  assert.equal(isTelegramMiniApp(null), false);
  assert.equal(isTelegramMiniApp({}), false);
  assert.equal(isTelegramMiniApp({ Telegram: { WebApp: { initData: "", platform: "unknown" } } }), false);
  assert.equal(isTelegramMiniApp({ Telegram: { WebApp: { initData: "user=%7B%7D&hash=abc", platform: "unknown" } } }), true);
  assert.equal(isTelegramMiniApp({ Telegram: { WebApp: { initData: "", platform: "ios" } } }), true);
  assert.equal(isTelegramMiniApp({ Telegram: { WebApp: { initData: "", platform: "android" } } }), true);

  // Native BackButton works inside Telegram WebView (initData OR known platform like android/ios)
  // and stays false in standalone browsers (empty initData + unknown/missing platform)
  assert.equal(hasTelegramBackButton(null), false);
  assert.equal(hasTelegramBackButton({ initData: "", platform: "unknown", BackButton: { show() {} } }), false);
  assert.equal(hasTelegramBackButton({ initData: "", platform: "android", BackButton: { show() {} } }), true);
  assert.equal(
    hasTelegramBackButton({
      initData: "user=1&hash=abc",
      platform: "android",
      BackButton: { show() {} },
      isVersionAtLeast: (v) => Number(v) <= 6.0
    }),
    false
  );
  assert.equal(
    hasTelegramBackButton({
      initData: "user=1&hash=abc",
      platform: "android",
      BackButton: { show() {} },
      isVersionAtLeast: (v) => Number(v) <= 8.0
    }),
    true
  );

  // Safe-area inset calculation sums safeAreaInset + contentSafeAreaInset cleanly
  assert.deepEqual(computeTelegramSafeArea(null), { top: 0, bottom: 0, isFullscreen: false });
  assert.deepEqual(
    computeTelegramSafeArea({
      isFullscreen: true,
      safeAreaInset: { top: 54, bottom: 34 },
      contentSafeAreaInset: { top: 46, bottom: 0 }
    }),
    { top: 100, bottom: 34, isFullscreen: true }
  );
  assert.deepEqual(
    computeTelegramSafeArea({
      isFullscreen: true,
      safeAreaInset: { top: 0, bottom: 0 },
      contentSafeAreaInset: { top: 0, bottom: 0 }
    }),
    { top: 92, bottom: 0, isFullscreen: true }
  );
});

test("11. Product Details sanitizer strips HTML & supplier names, fixes punctuation spacing, and builds clean metadata fallback", async () => {
  const { sanitizeCustomerDescription, getProductDetails } = await import("./productDetails.js");

  const cleaned = sanitizeCustomerDescription(
    "<p>Instant delivery after purchase.Under 1 Hour warranty via CheapTools.</p><p>Use https://2fa.live and email@example.com cleanly.</p>"
  );
  assert.ok(!cleaned.includes("<p>"));
  assert.ok(!/cheaptools/i.test(cleaned));
  assert.ok(cleaned.includes("purchase. Under 1 Hour warranty by BirrDrop."));
  assert.ok(cleaned.includes("https://2fa.live"));
  assert.ok(cleaned.includes("email@example.com"));

  const fallback = getProductDetails({
    id: "canva-test",
    name: "Canva Business 3M",
    category: "Design & Video",
    region: "Global",
    deliveryType: "Instant Code",
    description: ""
  });
  assert.ok(fallback.overview.includes("Category: Design & Video"));
  assert.ok(fallback.overview.includes("Region: Global"));
  assert.ok(fallback.overview.includes("Delivery Type:"));
  assert.ok(fallback.overview.includes("Warranty:"));
});

test("12. Manual Out of Stock products & individual packages stay visible on storefront (including Popular), while hidden/inactive items stay hidden", () => {
  const products = [
    {
      id: "pubg-bulkepin",
      name: "PUBG Mobile",
      category: "Game Currencies",
      deliveryType: "UID Top-Up",
      region: "Global",
      visible: true,
      availableStock: 99,
      inStock: true,
      packages: [
        { id: "uc-60", label: "60 UC", priceEtb: 220, stock: 50, inStock: true, active: true },
        { id: "uc-325", label: "325 UC", priceEtb: 1100, stock: 50, inStock: true, manualOutOfStock: true, active: true },
        { id: "uc-hidden", label: "660 UC", priceEtb: 2200, stock: 50, inStock: true, active: false }
      ]
    },
    {
      id: "chatgpt-manual-oos",
      name: "ChatGPT Plus 1M",
      category: "Subscriptions",
      deliveryType: "Instant Code",
      region: "Global",
      visible: true,
      featured: true,
      manualOutOfStock: true,
      availableStock: 20,
      inStock: true,
      packages: [{ id: "cg-1", label: "1 Month", priceEtb: 1200, stock: 20, inStock: true, active: true }]
    },
    {
      id: "hidden-netflix",
      name: "Netflix 1M",
      category: "Subscriptions",
      deliveryType: "Instant Code",
      region: "Global",
      visible: false,
      availableStock: 10,
      inStock: true,
      packages: [{ id: "nf-1", label: "1 Month", priceEtb: 500, stock: 10, inStock: true, active: true }]
    }
  ];

  const groups = buildGroupedCatalog(products);
  // Explicitly hidden product stays hidden
  assert.equal(groups.find((g) => g.groupKey === "netflix-sub"), undefined);

  // PUBG Mobile keeps both 60 UC (in stock) and 325 UC (manual OOS), while active:false 660 UC is hidden
  const pubg = groups.find((g) => g.groupKey === "pubg-mobile-topup");
  assert.ok(pubg);
  assert.equal(pubg.allOutOfStock, false);
  assert.equal(pubg.options.length, 2);
  assert.equal(pubg.options[0].packageId, "uc-60");
  assert.equal(pubg.options[0].outOfStock, false);
  assert.equal(pubg.options[1].packageId, "uc-325");
  assert.equal(pubg.options[1].outOfStock, true);

  // Product-level manualOutOfStock stays visible on storefront & Popular shelf, sorted after in-stock
  const chatgpt = groups.find((g) => g.groupKey === "chatgpt-ai");
  assert.ok(chatgpt);
  assert.equal(chatgpt.allOutOfStock, true);
  assert.equal(chatgpt.totalStock, 0);
  assert.equal(chatgpt.options[0].outOfStock, true);

  const popular = buildPopularGroupedShelf(groups, 8);
  assert.deepEqual(
    popular.map((g) => g.groupKey),
    ["pubg-mobile-topup", "chatgpt-ai"]
  );
});

test("13. Product details never render blank for title-only or Bulk Epin boilerplate descriptions, detect day/month warranties, and keep Free Fire squareImage valid", async () => {
  const { getProductDetails, parseDescriptionBlocks } = await import("./productDetails.js");
  const { brandFor } = await import("./brand.js");

  // Title-only description must trigger rich fallback and produce > 0 blocks
  const titleOnly = getProductDetails({
    id: "gemini-pro-18m-family-slot-nw",
    name: "Gemini Pro 18M Family Slot NW",
    category: "Subscriptions",
    region: "Global",
    deliveryMode: "subscription",
    description: "Gemini Pro 18M Family Slot NW"
  });
  const titleOnlyParsed = parseDescriptionBlocks(titleOnly.overview, "Gemini Pro 18M Family Slot NW");
  assert.ok(titleOnlyParsed.blocks.length >= 2);
  assert.equal(titleOnly.warranty, "No Warranty");

  // parseDescriptionBlocks itself never drops the only line when equal to productName
  assert.equal(parseDescriptionBlocks("Exact Title", "Exact Title").blocks.length, 1);

  // Bulk Epin 1-line stub triggers rich fallback; uid_topup displays "Automatic" without "(5–15 mins)"
  const bulkStub = getProductDetails({
    id: "be-topups-pubg-mobile-auto",
    name: "PUBG Mobile (Auto)",
    category: "Game Currencies",
    region: "Global",
    deliveryType: "UID Top-Up",
    description: "PUBG Mobile (Auto) — Automated instant delivery via BirrDrop."
  });
  assert.equal(bulkStub.deliveryMode, "uid_topup");
  assert.equal(bulkStub.deliveryTypeLabel, "Automatic");
  assert.equal(bulkStub.deliveryTime, "Automatic");
  assert.ok(bulkStub.overview.includes("Category: Game Currencies"));
  assert.ok(bulkStub.overview.includes("Delivery Type: Automatic"));
  assert.ok(!bulkStub.overview.includes("5–15 mins"));
  assert.ok(!bulkStub.overview.includes("Direct UID Top-Up"));

  // Non-UID delivery modes remain unchanged ("Digital Redeem Code (5–15 mins)")
  const giftCardDetails = getProductDetails({
    id: "be-giftcards-steam-wallet-global",
    name: "Steam Wallet (Global)",
    category: "Gift Cards",
    region: "Global",
    deliveryMode: "redeem_code",
    deliveryType: "Instant Code",
    requiresId: false,
    description: "Steam Wallet (Global) — Automated instant delivery via BirrDrop."
  });
  assert.equal(giftCardDetails.deliveryTypeLabel, "Digital Redeem Code");
  assert.equal(giftCardDetails.deliveryTime, "5–15 mins");
  assert.ok(giftCardDetails.overview.includes("Delivery Type: Digital Redeem Code (5–15 mins)"));

  // Explicit day/month/typo warranties detected accurately
  assert.equal(
    getProductDetails({
      name: "[LINK] Netflix Premium 4K UHD 1 Month (29 Day Warranty )Shared account",
      description: "Shared account"
    }).warranty,
    "29-Day Warranty"
  );
  assert.equal(
    getProductDetails({
      name: "Figma Pro Education Plan 2 year",
      description: "1 month guarantee.\nFormat, email:password"
    }).warranty,
    "1-Month Warranty"
  );
  assert.equal(
    getProductDetails({
      name: "SurfShark 2 Month Private Account Full Warrnaty-Unlimited Devices",
      description: "Private account"
    }).warranty,
    "Full Warranty"
  );

  // Free Fire squareImage points to real existing file (not missing -square.webp)
  const ffBrand = brandFor({ id: "be-topups-free-fire-mena", name: "Free Fire (MENA)" });
  assert.equal(ffBrand.squareImage, "/images/games/banners/free-fire.webp?v=2");
});

test("14. Live storefront single source of truth: Lovable Pro in AI Tools, Admin category order/visibility, custom categories, and shelf pinning/exclusion/Under 600 ETB", async () => {
  const { brandFor } = await import("./brand.js");
  // Lovable Pro & Replit Core classify into AI Tools (not VPN & Software)
  assert.equal(classifyProductGroup({ id: "lovable-pro-3m-nw", name: "Lovable Pro 3m NW" }).categoryId, "ai-tools");
  assert.equal(classifyProductGroup({ id: "lovable-pro-3m-nw", name: "Lovable Pro 3m NW" }).title, "Lovable");
  const lovableBrand = brandFor({ id: "lovable-pro-3m-nw", name: "Lovable Pro 3m NW" });
  assert.equal(lovableBrand.image, "/images/brands/lovable.svg");
  assert.equal(lovableBrand.isBrandLogo, true);
  assert.equal(lovableBrand.badge, "LOVABLE");
  assert.equal(classifyProductGroup({ id: "replit-core-3m-nw", name: "Replit Core 3m NW" }).categoryId, "ai-tools");
  assert.equal(classifyProductGroup({ id: "replit-core-3m-nw", name: "Replit Core 3m NW" }).groupKey, "replit-ai");
  assert.equal(classifyProductGroup({ id: "replit-core-3m-nw", name: "Replit Core 3m NW" }).title, "Replit");
  const replitBrand = brandFor({ id: "replit-core-3m-nw", name: "Replit Core 3m NW" });
  assert.equal(replitBrand.image, "/images/brands/replit.svg");
  assert.equal(replitBrand.isBrandLogo, true);
  assert.equal(replitBrand.badge, "REPLIT");

  const liveCategories = [
    { id: "cat-ai-tools", slug: "ai-tools", name: "AI Tools", sortOrder: 0, visible: true },
    { id: "cat-game-topups", slug: "game-topups", name: "Game Top-Ups", sortOrder: 1, visible: true },
    { id: "cat-bundles", slug: "bundles", name: "Bundles", sortOrder: 2, visible: true },
    { id: "cat-vpn-software", slug: "vpn-software", name: "VPN & Software", sortOrder: 3, visible: false }
  ];

  const sample = [
    {
      id: "lovable-pro-3m-nw",
      name: "Lovable Pro 3m NW",
      category: "AI Tools",
      deliveryType: "Subscription Activation",
      availableStock: 10,
      packages: [{ id: "lv-1", label: "Lovable Pro 3m", priceEtb: 550, stock: 10 }]
    },
    {
      id: "canva-pro-2-years",
      name: "Canva Pro 2 Years",
      category: "Bundles", // Admin explicitly moved Canva into custom category "Bundles"
      deliveryType: "Instant Code",
      availableStock: 10,
      packages: [{ id: "cv-1", label: "Canva Pro 2 Years", priceEtb: 400, stock: 10 }]
    },
    {
      id: "be-topups-pubg-mobile-auto",
      name: "PUBG Mobile (Auto)",
      category: "Game Top-Ups",
      deliveryType: "UID Top-Up",
      availableStock: 20,
      packages: [{ id: "pg-1", label: "60 UC", priceEtb: 220, stock: 20 }]
    },
    {
      id: "surfshark-2m",
      name: "SurfShark 2 Month",
      category: "VPN & Software",
      deliveryType: "Instant Code",
      availableStock: 5,
      packages: [{ id: "ss-1", label: "SurfShark 2M", priceEtb: 900, stock: 5 }]
    }
  ];

  // Explicit product.category resolves against liveCategories (including custom "Bundles")
  assert.equal(resolveProductCategorySlug(sample[1], liveCategories), "bundles");

  const groups = buildGroupedCatalog(sample, Date.now(), liveCategories);
  const canvaGroup = groups.find((g) => g.members.some((m) => m.id === "canva-pro-2-years"));
  assert.equal(canvaGroup.categoryId, "bundles");

  // Category rows follow Admin's exact sortOrder and omit hidden categories
  const rows = buildCategoryRows(groups, liveCategories);
  assert.deepEqual(rows.map((r) => r.id), ["ai-tools", "game-topups", "bundles"]);
  assert.ok(!rows.some((r) => r.id === "vpn-software"));

  // Popular shelf honors Admin's pinned includeProductIds order + excludeProductIds removal
  const popularFilter = {
    id: "filter-popular",
    label: "Popular",
    slug: "popular",
    type: "flag",
    placement: "home_shelf",
    config: {
      flag: "popular",
      includeProductIds: ["canva-pro-2-years", "lovable-pro-3m-nw"],
      excludeProductIds: ["be-topups-pubg-mobile-auto"]
    },
    visible: true
  };
  const popShelf = buildGroupedShelfForFilter(groups, popularFilter, liveCategories, { limit: 12 });
  assert.equal(popShelf[0].members[0].id, "canva-pro-2-years");
  assert.equal(popShelf[1].members[0].id, "lovable-pro-3m-nw");
  assert.ok(!popShelf.some((g) => g.members.some((m) => m.id === "be-topups-pubg-mobile-auto")));

  // Under 600 ETB shelf matches only <= 600 ETB (excludes 900 ETB SurfShark), sorted by price
  const under600Filter = {
    id: "filter-under-600",
    label: "Under 600 ETB",
    slug: "under-600-etb",
    type: "max_price",
    placement: "home_shelf",
    config: { maxPrice: 600, includeProductIds: [], excludeProductIds: [] },
    visible: true
  };
  const budgetShelf = buildGroupedShelfForFilter(groups, under600Filter, liveCategories, { limit: 12 });
  assert.deepEqual(
    budgetShelf.map((g) => g.members[0].id),
    ["be-topups-pubg-mobile-auto", "canva-pro-2-years", "lovable-pro-3m-nw"]
  );

  // Manual shelf strictly preserves Admin's exact productIds order
  const manualFilter = {
    id: "filter-manual",
    label: "Staff Picks",
    slug: "staff-picks",
    type: "manual",
    placement: "home_shelf",
    config: { productIds: ["lovable-pro-3m-nw", "be-topups-pubg-mobile-auto"] },
    visible: true
  };
  const manualShelf = buildGroupedShelfForFilter(groups, manualFilter, liveCategories, { limit: 12 });
  assert.deepEqual(
    manualShelf.map((g) => g.members[0].id),
    ["lovable-pro-3m-nw", "be-topups-pubg-mobile-auto"]
  );
});
