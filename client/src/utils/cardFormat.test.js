import test from "node:test";
import assert from "node:assert/strict";
import {
  formatCardDisplay,
  getCardStockState,
  isRecentlyAdded,
  sortOutOfStockLast
} from "./cardFormat.js";

test("1. Subscriptions: strips NW/FW/CDK/Promo/PIX/WxxD/Slot-, normalizes brands, moves format to subtitle", () => {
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
      subtitle: "1 Month · Instant Code",
      pill: "1 month"
    },
    {
      product: { name: "100$ API Claude 30D (FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "100$ API Claude 30D (FW)" }] },
      title: "Claude API $100",
      subtitle: "30 Days · API Credit",
      pill: "30 days"
    },
    {
      product: { name: "500$ API CLAUDE 30D (FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "500$ API CLAUDE 30D (FW)" }] },
      title: "Claude API $500",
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
      product: { name: "Eleven Labs Creator 1m NW", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "ElevenLabs Creator 1m NW" }] },
      title: "ElevenLabs Creator",
      subtitle: "1 Month · Instant Code",
      pill: "1 month"
    },
    {
      product: { name: "iLovePdf Premium 1Yr", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "iLovePdf Premium 1Yr" }] },
      title: "iLovePDF Premium",
      subtitle: "1 Year · Instant Code",
      pill: "1 year"
    },
    {
      product: { name: "Capcut Pro 1M(FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Capcut Pro 1M(FW)" }] },
      title: "CapCut Pro",
      subtitle: "1 Month · Instant Code",
      pill: "1 month"
    },
    {
      product: { name: "Promo Linkedin Career 3M(NW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Promo Linkedin Career 3M(NW)" }] },
      title: "LinkedIn Career",
      subtitle: "3 Months · Instant Code",
      pill: "3 months"
    },
    {
      product: { name: "Surfshark 2 month Coupon", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Surfshark 2 month Coupon" }] },
      title: "Surfshark",
      subtitle: "2 Months · Coupon",
      pill: "2 months"
    },
    {
      product: { name: "SurfShark 2M Private Account (FW)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "SurfShark 2 Month Private Account Full Warrnaty-Unlimited Devices" }] },
      title: "Surfshark",
      subtitle: "2 Months · Private Account",
      pill: "2 months"
    },
    {
      product: { name: "Chatgpt plus 1M (PIX) NW", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Chatgpt plus 1M (PIX) NW" }] },
      title: "ChatGPT Plus",
      subtitle: "1 Month · Instant Code",
      pill: "1 month"
    },
    {
      product: { name: "Grammarly Pro 12M(W10D)", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Grammarly Pro 12M(W10D)" }] },
      title: "Grammarly Pro",
      subtitle: "1 Year · Instant Code",
      pill: "1 year"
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
  }
});

test("2. Games & regions: expands BH/BY/KW, keeps MENA/UC/VP/BC/WOW Coins/OEM, hides duration pill on one-time items", () => {
  const pubgAuto = {
    name: "PUBG Mobile (Auto)",
    category: "Game Currencies",
    deliveryType: "UID Top-Up",
    packages: [
      { id: "1", label: "325 WOW Coins" },
      { id: "2", label: "Prime (12 Months)" }
    ]
  };
  const r1 = formatCardDisplay(pubgAuto, pubgAuto.packages[0]);
  assert.equal(r1.title, "PUBG Mobile · 325 WOW Coins");
  assert.equal(r1.subtitle, "Instant Top-Up");
  assert.equal(r1.durationPill, null);

  const r2 = formatCardDisplay(pubgAuto, pubgAuto.packages[1]);
  assert.equal(r2.title, "PUBG Mobile · Prime");
  assert.equal(r2.subtitle, "1 Year · Instant Top-Up");
  assert.equal(r2.durationPill, "1 year");

  const pubgManual = formatCardDisplay(
    { name: "PUBG Mobile (Manual)", category: "Game Currencies", deliveryType: "UID Top-Up", packages: [{ id: "1", label: "325 UC" }, { id: "2", label: "660 UC" }] },
    { id: "1", label: "325 UC" }
  );
  assert.equal(pubgManual.title, "PUBG Mobile · 325 UC");
  assert.equal(pubgManual.subtitle, "Manual Top-Up");
  assert.equal(pubgManual.durationPill, null);

  const pubgReserve = formatCardDisplay(
    { name: "PUBG Mobile (Reserve)", category: "Game Currencies", deliveryType: "UID Top-Up", packages: [{ id: "1", label: "60 UC" }, { id: "2", label: "325 UC" }] },
    { id: "1", label: "60 UC" }
  );
  assert.equal(pubgReserve.subtitle, "Reserved Top-Up");

  const valBh = formatCardDisplay(
    { name: "Valorant VP (BH Region)", category: "Game Passes", deliveryType: "Instant Code", packages: [{ id: "1", label: "1000 VP" }, { id: "2", label: "2575 VP" }] },
    { id: "1", label: "1000 VP" }
  );
  assert.equal(valBh.title, "Valorant · 1000 VP");
  assert.equal(valBh.subtitle, "Bahrain · Instant Code");
  assert.equal(valBh.durationPill, null);

  const valBy = formatCardDisplay(
    { name: "Valorant VP (BY Region)", category: "Game Passes", deliveryType: "Instant Code", packages: [{ id: "1", label: "475 VP" }, { id: "2", label: "1520 VP" }] },
    { id: "1", label: "475 VP" }
  );
  assert.equal(valBy.subtitle, "Belarus · Instant Code");

  const valKw = formatCardDisplay(
    { name: "Valorant VP (KW Region)", category: "Game Passes", deliveryType: "Instant Code", packages: [{ id: "1", label: "5350 VP" }] },
    { id: "1", label: "5350 VP" }
  );
  assert.equal(valKw.subtitle, "Kuwait · Instant Code");

  const ffMena = formatCardDisplay(
    { name: "Free Fire (MENA)", category: "Game Currencies", deliveryType: "UID Top-Up", packages: [{ id: "1", label: "231 Diamonds" }, { id: "2", label: "530 Diamonds" }] },
    { id: "1", label: "231 Diamonds" }
  );
  assert.equal(ffMena.title, "Free Fire · 231 Diamonds");
  assert.equal(ffMena.subtitle, "MENA · Instant Top-Up");
  assert.equal(ffMena.durationPill, null);

  const mlExcl = formatCardDisplay(
    { name: "Mobile Legends (Exclusive)", category: "Game Currencies", deliveryType: "UID Top-Up", packages: [{ id: "1", label: "794 Diamonds" }, { id: "2", label: "5 Diamonds" }] },
    { id: "1", label: "794 Diamonds" }
  );
  assert.equal(mlExcl.title, "Mobile Legends · 794 Diamonds");
  assert.equal(mlExcl.subtitle, "Exclusive · Instant Top-Up");

  const win = formatCardDisplay(
    { name: "Microsoft Windows", category: "Subscriptions", deliveryType: "Instant Code", packages: [{ id: "1", label: "Windows 10 OEM Home" }, { id: "2", label: "Windows 11 OEM Home" }] },
    { id: "1", label: "Windows 10 OEM Home" }
  );
  assert.equal(win.title, "Windows 10 OEM Home");
  assert.equal(win.subtitle, "Instant Code");
  assert.equal(win.durationPill, null);
});

test("3. Stock badge rule: show only 1..10, hide > 10, always show Out of stock for 0", () => {
  assert.deepEqual(getCardStockState({ availableStock: 0 }), {
    outOfStock: true,
    stock: 0,
    badgeText: "Out of stock",
    showLowStock: false
  });
  assert.deepEqual(getCardStockState({ availableStock: 5 }), {
    outOfStock: false,
    stock: 5,
    badgeText: "5 left",
    showLowStock: true
  });
  assert.deepEqual(getCardStockState({ availableStock: 10 }), {
    outOfStock: false,
    stock: 10,
    badgeText: "10 left",
    showLowStock: true
  });
  assert.deepEqual(getCardStockState({ availableStock: 11 }), {
    outOfStock: false,
    stock: 11,
    badgeText: null,
    showLowStock: false
  });
  assert.deepEqual(getCardStockState({ availableStock: 500 }), {
    outOfStock: false,
    stock: 500,
    badgeText: null,
    showLowStock: false
  });
});

test("4. New badge rule: show ONLY within last 14 days, hidden when createdAt missing or > 14 days", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(isRecentlyAdded({}, now), false);
  assert.equal(isRecentlyAdded({ createdAt: null }, now), false);
  assert.equal(isRecentlyAdded({ createdAt: "2026-12-15T12:00:00Z" }, now), true); // 6 days ago
  assert.equal(isRecentlyAdded({ createdAt: "2026-12-07T12:00:00Z" }, now), true); // exactly 14 days
  assert.equal(isRecentlyAdded({ createdAt: "2026-12-06T12:00:00Z" }, now), false); // 15 days ago
});

test("5. Stable sortOutOfStockLast pushes OOS items to the end while preserving in-stock order", () => {
  const items = [
    { product: { id: "a", availableStock: 0 }, pkg: { id: "p1" } },
    { product: { id: "b", availableStock: 15 }, pkg: { id: "p2" } },
    { product: { id: "c", availableStock: 0 }, pkg: { id: "p3" } },
    { product: { id: "d", availableStock: 3 }, pkg: { id: "p4" } },
    { product: { id: "e", availableStock: 25 }, pkg: { id: "p5" } }
  ];
  const sorted = sortOutOfStockLast(items);
  assert.deepEqual(
    sorted.map((x) => x.product.id),
    ["b", "d", "e", "a", "c"]
  );
});
