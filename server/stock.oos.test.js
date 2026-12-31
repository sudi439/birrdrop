import test from "node:test";
import assert from "node:assert/strict";
import { computeProductAvailableStock, decorateProductWithStock } from "./stock.js";
import { buildStorefrontCategorySummaries } from "./storefrontCategories.js";
import { filterBuyerBulkEpinFields } from "./bulkepin.js";
import { isTruncatedDescription } from "./cheaptools.js";

test("decorateProductWithStock keeps product-level and package-level manualOutOfStock items visible while marking them outOfStock", () => {
  const manualOosProduct = {
    id: "chatgpt-plus",
    name: "ChatGPT Plus 1M",
    category: "Subscriptions",
    visible: true,
    manualOutOfStock: true,
    stock: 25,
    packages: [
      { id: "p-1", label: "1 Month", priceEtb: 1200, stock: 25, inStock: true, active: true }
    ]
  };

  const decoratedWhole = decorateProductWithStock(manualOosProduct, null, {
    onlyActivePackages: true
  });
  assert.equal(decoratedWhole.inStock, false);
  assert.equal(decoratedWhole.outOfStock, true);
  assert.equal(decoratedWhole.availableStock, 0);
  assert.equal(decoratedWhole.manualOutOfStock, true);
  assert.equal(decoratedWhole.packages.length, 1);
  assert.equal(decoratedWhole.packages[0].inStock, false);
  assert.equal(decoratedWhole.packages[0].outOfStock, true);
  assert.equal(decoratedWhole.packages[0].stock, 0);

  const mixedGame = {
    id: "pubg-be",
    name: "PUBG Mobile",
    category: "Game Currencies",
    deliveryType: "UID Top-Up",
    visible: true,
    packages: [
      { id: "uc-60", label: "60 UC", priceEtb: 220, stock: 30, inStock: true, active: true },
      {
        id: "uc-325",
        label: "325 UC",
        priceEtb: 1100,
        stock: 30,
        inStock: true,
        manualOutOfStock: true,
        active: true
      },
      { id: "uc-zero", label: "660 UC", priceEtb: 2200, stock: 0, inStock: false, active: true },
      { id: "uc-inactive", label: "1800 UC", priceEtb: 5500, stock: 10, inStock: true, active: false }
    ]
  };

  const decoratedMixed = decorateProductWithStock(mixedGame, null, { onlyActivePackages: true });
  assert.equal(decoratedMixed.inStock, true);
  assert.equal(decoratedMixed.outOfStock, false);
  assert.equal(decoratedMixed.availableStock, 30);
  // Active packages (including manual OOS and zero stock) stay visible; only active: false is excluded
  assert.deepEqual(
    decoratedMixed.packages.map((p) => p.id),
    ["uc-60", "uc-325", "uc-zero"]
  );
  assert.equal(decoratedMixed.packages[0].outOfStock, false);
  assert.equal(decoratedMixed.packages[1].outOfStock, true);
  assert.equal(decoratedMixed.packages[1].stock, 0);
  assert.equal(decoratedMixed.packages[2].outOfStock, true);
  assert.equal(decoratedMixed.packages[2].stock, 0);

  // Category summaries still count OOS products and active OOS packages
  const summaries = buildStorefrontCategorySummaries([decoratedWhole, decoratedMixed]);
  const aiCat = summaries.find((c) => c.id === "ai-tools");
  const gamesCat = summaries.find((c) => c.id === "game-topups");
  assert.equal(aiCat.itemCount, 1);
  assert.equal(aiCat.packageCount, 1);
  assert.equal(gamesCat.itemCount, 1);
  assert.equal(gamesCat.packageCount, 3);
});

test("computeProductAvailableStock respects package-level manualOutOfStock even on inline code-pool products", () => {
  const poolProd = {
    id: "pool-item",
    name: "Voucher Pool",
    codePool: ["CODE-1", "CODE-2"],
    packages: [
      { id: "pkg-a", label: "Pack A", active: true, manualOutOfStock: true },
      { id: "pkg-b", label: "Pack B", active: true }
    ]
  };
  const stockInfo = computeProductAvailableStock(poolProd);
  assert.equal(stockInfo.inStock, true);
  assert.equal(stockInfo.packageStocks.get("pkg-a").inStock, false);
  assert.equal(stockInfo.packageStocks.get("pkg-a").stock, 0);
  assert.equal(stockInfo.packageStocks.get("pkg-b").inStock, true);
  assert.equal(stockInfo.packageStocks.get("pkg-b").stock, 2);
});

test("filterBuyerBulkEpinFields excludes internal card_id/game_id/key_id and never requires buyer input for giftcards/gamekeys", () => {
  assert.deepEqual(
    filterBuyerBulkEpinFields(
      [{ key: "card_id", label: "Card Id" }, { key: "quantity", label: "Qty" }],
      "giftcards"
    ),
    []
  );
  assert.deepEqual(
    filterBuyerBulkEpinFields(
      [{ key: "key_id", label: "Key Id" }],
      "gamekeys"
    ),
    []
  );
  const topupFields = filterBuyerBulkEpinFields(
    [{ key: "player_id", label: "Player ID" }, { key: "server_id", label: "Zone ID" }, { key: "offer_id", label: "Offer" }],
    "topups"
  );
  assert.deepEqual(
    topupFields.map((f) => f.key),
    ["player_id", "server_id"]
  );
});

test("isTruncatedDescription flags empty, ellipsis-truncated, and title-only descriptions", () => {
  assert.equal(isTruncatedDescription("", "Gemini Pro"), true);
  assert.equal(isTruncatedDescription("Gemini Pro 18M Family Slot NW", "Gemini Pro 18M Family Slot NW"), true);
  assert.equal(isTruncatedDescription("Enjoy full access...", "Gemini Pro"), true);
  assert.equal(isTruncatedDescription("Full multi-line description\n- Feature 1", "Gemini Pro"), false);
});
