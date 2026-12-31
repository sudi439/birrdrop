import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFallbackProductDetails,
  buildOrderDeliveredHtml,
  DEFAULT_PRODUCT_DETAILS_MAX_CHARS,
  notifyOrderCompleted,
  notifyOrderPlaced,
  resolveOrderProductDetails,
  TELEGRAM_SAFE_MAX_CHARS
} from "./telegramNotify.js";
import {
  buildBulkEpinBuyerTelegramMessage,
  notifyBulkEpinBuyerTelegram
} from "./bulkepin.js";

test("1. Order Delivered HTML includes all required fields plus clean Product Details section", () => {
  const order = {
    id: "ORD-DEL-1001",
    telegramId: "546428556",
    productId: "chatgpt-plus-1m",
    productName: "ChatGPT Plus 1 Month Full Warranty",
    packageLabel: "1 Month",
    priceEtb: 3400,
    targetAccount: "5123456789",
    verifiedNickname: "zx♡FARIs",
    voucherCode: "user@example.com | Pass123! | 2FA-KEY",
    redeemUrl: "https://chatgpt.com/settings/security?view=passkeys",
    note: "Delivered automatically.",
    status: "Delivered"
  };
  const product = {
    id: "chatgpt-plus-1m",
    name: "ChatGPT Plus 1 Month Full Warranty",
    category: "Subscriptions",
    region: "Global",
    description:
      "<p>ChatGPT Plus private account.</p><ul><li>Full 1 Month Warranty</li><li>Format: Mail | Pass | 2FA</li></ul>"
  };

  const { html, details } = buildOrderDeliveredHtml({ order, product });

  assert.equal(details.isFallback, false);
  assert.equal(details.truncated, false);
  assert.ok(html.includes("<b>Order Delivered</b>"));
  assert.ok(html.includes("Item: ChatGPT Plus 1 Month Full Warranty — 1 Month"));
  assert.ok(html.includes("Total: <code>3,400 ETB</code>"));
  assert.ok(html.includes("Order ID: <code>ORD-DEL-1001</code>"));
  assert.ok(html.includes("Account: <code>5123456789</code> (zx♡FARIs)"));
  assert.ok(html.includes("Code / Credentials:\n<code>user@example.com | Pass123! | 2FA-KEY</code>"));
  assert.ok(
    html.includes(
      'Redeem Link: <a href="https://chatgpt.com/settings/security?view=passkeys">https://chatgpt.com/settings/security?view=passkeys</a>'
    )
  );
  assert.ok(html.includes("Status: Delivered"));
  assert.ok(html.includes("<b>Product Details</b>"));
  assert.ok(html.includes("ChatGPT Plus private account."));
  assert.ok(html.includes("- Full 1 Month Warranty"));
  assert.ok(!html.includes("<p>") && !html.includes("<li>"));
  assert.ok(html.length <= TELEGRAM_SAFE_MAX_CHARS);
});

test("2. Escapes HTML special characters safely and scrubs upstream supplier names", () => {
  const order = {
    id: "ORD-ESC-2002",
    productName: "Pro <Dev> & Tools_Plan *1M*",
    packageLabel: "Tier <A&B>",
    priceEtb: 1200,
    targetAccount: "id_<123>&456",
    verifiedNickname: "<Hero&King>",
    voucherCode: "CODE<1>&2_3*4",
    status: "Delivered"
  };
  const product = {
    id: "pro-dev",
    name: "Pro <Dev> & Tools_Plan *1M*",
    category: "Subscriptions",
    description:
      'Use code <fast> & verify at 2fa.live "now" — supplied via CheapTools (https://www.cheaptools.shop/x) with _markdown_ *stars*.'
  };

  const { html } = buildOrderDeliveredHtml({ order, product });

  assert.ok(html.includes("Pro &lt;Dev&gt; &amp; Tools_Plan *1M* — Tier &lt;A&amp;B&gt;"));
  assert.ok(html.includes("<code>id_&lt;123&gt;&amp;456</code> (&lt;Hero&amp;King&gt;)"));
  assert.ok(html.includes("<code>CODE&lt;1&gt;&amp;2_3*4</code>"));
  assert.ok(html.includes("&amp; verify at 2fa.live &quot;now&quot;"));
  assert.ok(html.includes("by BirrDrop"));
  assert.ok(!/cheaptools/i.test(html));
  // Ensure no unescaped "<fast>" tag slipped through
  assert.ok(!html.includes("<fast>"));
  assert.ok(!html.includes("<Dev>"));
  assert.ok(!html.includes("<Hero"));
});

test("3. Empty, title-only, and generic 1-line Bulk Epin stub descriptions fall back to structured summary", () => {
  // 3a. Generic 1-line Bulk Epin top-up stub
  const pubgOrder = {
    id: "ORD-PUBG-1",
    productId: "be-topups-pubg-mobile-auto",
    productName: "PUBG Mobile (Auto)",
    packageLabel: "60 UC",
    priceEtb: 190,
    targetAccount: "5199999999",
    status: "Delivered"
  };
  const pubgProduct = {
    id: "be-topups-pubg-mobile-auto",
    name: "PUBG Mobile (Auto)",
    category: "Game Currencies",
    region: "Global",
    deliveryType: "UID Top-Up",
    bulkepinKind: "topups",
    requiresId: true,
    description: "PUBG Mobile (Auto) — Automated instant delivery via BirrDrop."
  };
  const pubgDetails = resolveOrderProductDetails(pubgProduct, pubgOrder);
  assert.equal(pubgDetails.isFallback, true);
  assert.ok(pubgDetails.text.includes("Category: Game Currencies"));
  assert.ok(pubgDetails.text.includes("Delivery Type: Automatic"));
  assert.ok(!pubgDetails.text.includes("Direct UID Top-Up"));
  assert.ok(!pubgDetails.text.includes("5–15 mins"));
  assert.ok(pubgDetails.text.includes("Region: Global"));
  assert.ok(pubgDetails.text.includes("Warranty: BirrDrop delivery guarantee"));

  // 3b. Bulk Epin gift card stub -> Digital Redeem Code + MENA region
  const xboxProduct = {
    id: "be-giftcards-xbox-game-pass-mena",
    name: "Xbox Game Pass (MENA)",
    category: "Gift Cards",
    region: "MENA",
    deliveryMode: "redeem_code",
    bulkepinKind: "giftcards",
    requiresId: false,
    description: "Xbox Game Pass (MENA) — Automated instant delivery via BirrDrop."
  };
  const xboxDetails = resolveOrderProductDetails(xboxProduct, { productName: xboxProduct.name });
  assert.equal(xboxDetails.isFallback, true);
  assert.ok(xboxDetails.text.includes("Category: Gift Cards"));
  assert.ok(xboxDetails.text.includes("Delivery Type: Digital Redeem Code"));
  assert.ok(xboxDetails.text.includes("Region: MENA"));

  // 3c. Title-only CheapTools description -> structured fallback with No Warranty
  const geminiTitleOnly = {
    id: "gemini-pro-18m-family-slot-nw",
    name: "Gemini Pro 18M Family Slot NW",
    category: "Subscriptions",
    region: "Global",
    deliveryMode: "subscription",
    description: "Gemini Pro 18M Family Slot NW"
  };
  const geminiDetails = resolveOrderProductDetails(geminiTitleOnly, {
    productName: geminiTitleOnly.name
  });
  assert.equal(geminiDetails.isFallback, true);
  assert.ok(geminiDetails.text.includes("Category: Subscriptions"));
  assert.ok(geminiDetails.text.includes("Delivery Type: Subscription Activation"));
  assert.ok(geminiDetails.text.includes("Warranty: No Warranty"));

  // 3d. Empty description / missing product
  const fallbackOnly = buildFallbackProductDetails({}, { productName: "Netflix (29 Day Warranty)" });
  assert.ok(fallbackOnly.includes("Warranty: 29-Day Warranty"));
});

test("4. Truncates very long descriptions safely without breaking HTML entities and enforces < 4096 limit", () => {
  const longDesc = Array.from(
    { length: 40 },
    (_, i) => `Step ${i + 1}: Check settings & confirm <account> access for your subscription plan.`
  ).join("\n");

  const resolved = resolveOrderProductDetails(
    { name: "Long Plan", description: longDesc },
    { productName: "Long Plan" }
  );
  assert.equal(resolved.isFallback, false);
  assert.equal(resolved.truncated, true);
  assert.ok(resolved.text.endsWith("…"));
  assert.ok(resolved.text.length <= DEFAULT_PRODUCT_DETAILS_MAX_CHARS);

  // Even with a huge credential payload + entity-heavy description, total HTML stays <= TELEGRAM_SAFE_MAX_CHARS (< 4096)
  const hugeCode = "KEY-".repeat(820); // ~3,280 chars
  const entityHeavyDesc = "Check A & B < C > D ".repeat(120);
  const { html } = buildOrderDeliveredHtml({
    order: {
      id: "ORD-HUGE-4004",
      productName: "Enterprise License",
      packageLabel: "Annual",
      priceEtb: 12000,
      voucherCode: hugeCode,
      status: "Delivered"
    },
    product: {
      name: "Enterprise License",
      description: entityHeavyDesc
    }
  });

  assert.ok(html.length <= TELEGRAM_SAFE_MAX_CHARS, `Expected <= ${TELEGRAM_SAFE_MAX_CHARS}, got ${html.length}`);
  assert.ok(html.length < 4096);
  assert.ok(html.includes("ORD-HUGE-4004"));
  assert.ok(html.includes("Status: Delivered"));
  // Never end with a broken HTML entity like "&am…" or "&l…"
  assert.ok(!/&[a-z#0-9]+…$/i.test(html));
});

test("5. Bulk Epin delivered Telegram builder uses HTML mode with Product Details & preserves web_app button", () => {
  const built = buildBulkEpinBuyerTelegramMessage(
    {
      id: "ORD-BE-5005",
      productId: "be-giftcards-steam-wallet-global",
      productName: "Steam Wallet (Global)",
      packageLabel: "10 USD",
      priceEtb: 2200,
      voucherCode: "STEAM-ABCD-1234",
      status: "Delivered"
    },
    "delivered",
    null,
    {
      id: "be-giftcards-steam-wallet-global",
      name: "Steam Wallet (Global)",
      category: "Gift Cards",
      region: "Global",
      deliveryMode: "redeem_code",
      bulkepinKind: "giftcards",
      description: "Steam Wallet (Global) — Automated instant delivery via BirrDrop."
    }
  );

  assert.equal(built.statusKey, "completed");
  assert.equal(built.parseMode, "HTML");
  assert.ok(built.text.includes("<b>Order Delivered — BirrDrop</b>"));
  assert.ok(built.text.includes("Total: <code>2,200 ETB</code>"));
  assert.ok(built.text.includes("<code>STEAM-ABCD-1234</code>"));
  assert.ok(built.text.includes("<b>Product Details</b>"));
  assert.ok(built.text.includes("Delivery Type: Digital Redeem Code"));
  assert.equal(built.replyMarkup?.inline_keyboard?.[0]?.[0]?.text, "View Order in BirrDrop");
});

test("6. Order Placed message stays short (no Product Details) and notification errors never throw", async () => {
  const origFetch = globalThis.fetch;
  const origToken = process.env.TELEGRAM_BOT_TOKEN;
  const origSkip = globalThis.__BIRRDROP_SKIP_TG_NOTIFY__;
  const sentPayloads = [];

  try {
    globalThis.__BIRRDROP_SKIP_TG_NOTIFY__ = false;
    process.env.TELEGRAM_BOT_TOKEN = "9133301979:TESTTOKEN_DO_NOT_USE_1234567890";
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes("api.telegram.org")) {
        sentPayloads.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      throw new Error("unexpected_fetch");
    };

    // Order Placed (Processing) must NOT include Product Details
    await notifyOrderPlaced({
      order: {
        id: "ORD-PLACED-6001",
        telegramId: "546428556",
        productName: "PUBG Mobile",
        packageLabel: "60 UC",
        priceEtb: 190,
        status: "Processing"
      },
      product: {
        id: "pubg",
        name: "PUBG Mobile",
        description: "Long custom product description that should NOT appear in Order Placed."
      }
    });
    assert.equal(sentPayloads.length, 1);
    assert.ok(sentPayloads[0].text.includes("<b>Order Placed</b>"));
    assert.ok(!sentPayloads[0].text.includes("Product Details"));

    // Simulate network failure -> neither notifyOrderCompleted nor notifyBulkEpinBuyerTelegram throws
    globalThis.fetch = async () => {
      throw new Error("ECONNRESET simulated Telegram outage");
    };

    const failRes1 = await notifyOrderCompleted({
      order: {
        id: "ORD-FAIL-6002",
        telegramId: "546428556",
        productName: "Canva Pro",
        packageLabel: "2 Years",
        priceEtb: 700,
        status: "Delivered"
      },
      product: {
        id: "canva",
        name: "Canva Pro",
        description: "Full Canva Pro 2-year access."
      }
    });
    assert.equal(failRes1.ok, false);

    const failRes2 = await notifyBulkEpinBuyerTelegram(
      {
        id: "ORD-FAIL-6003",
        telegramId: "546428556",
        productName: "PUBG Mobile",
        packageLabel: "60 UC",
        priceEtb: 190,
        status: "Delivered"
      },
      "delivered",
      null,
      { id: "pubg", name: "PUBG Mobile", category: "Game Currencies", deliveryType: "UID Top-Up" }
    );
    assert.equal(failRes2.sent, false);
  } finally {
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origSkip === undefined) delete globalThis.__BIRRDROP_SKIP_TG_NOTIFY__;
    else globalThis.__BIRRDROP_SKIP_TG_NOTIFY__ = origSkip;
  }
});
