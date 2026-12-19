// Enriched product details, specs, redemption steps, policies, and verified buyer reviews
// for the BirrDrop full-page product detail view.

/**
 * Single fallback config flag for placeholder/seed reviews.
 * - Real verified buyer reviews from the database (`product.stats.reviews` / `product.reviews`)
 *   are ALWAYS pulled first.
 * - Whenever a product has >= 1 real verified review, seed reviews are automatically hidden.
 * - Keep `false` in production so products with no verified buyer reviews show a clean
 *   "No verified reviews yet" state instead of hardcoded mock reviews.
 */
export const ENABLE_FALLBACK_SEED_REVIEWS = false;

const PRODUCT_META = {
  "pubg-uc": {
    views: "2.4k",
    sold: "680+",
    rating: 4.9,
    reviewCount: 94,
    warranty: "Guaranteed UC credit",
    region: "Global Server (Non-KR/JP)",
    deliveryTime: "5 – 15 minutes",
    overview:
      "Instant-verified PUBG Mobile UC credited straight to your Character ID. No account password required — simply verify your nickname before checkout and track delivery live in your Orders tab.",
    steps: [
      "Select your desired UC package above.",
      "Enter your PUBG Mobile Player ID (UID) and tap Verify to confirm your in-game nickname.",
      "Complete checkout using your BirrDrop ETB wallet — UC arrives directly in your in-game mailbox."
    ],
    reviews: [
      {
        id: "r-pubg-1",
        author: "Dawit M.",
        date: "2 days ago",
        rating: 5,
        comment: "Verified my PUBG nickname right away and got my 660 UC in under 6 minutes after paying with Telebirr. Smooth."
      },
      {
        id: "r-pubg-2",
        author: "Bereket A.",
        date: "5 days ago",
        rating: 5,
        comment: "Best ETB rates I have used so far. Ordered 325 UC for Royale Pass and tracked it live until delivered."
      },
      {
        id: "r-pubg-3",
        author: "Yonas K.",
        date: "1 week ago",
        rating: 5,
        comment: "No login needed, just my UID. Fast and reliable every time."
      }
    ]
  },
  "ff-diamonds": {
    views: "1.9k",
    sold: "510+",
    rating: 4.9,
    reviewCount: 72,
    warranty: "Guaranteed Diamond credit",
    region: "MEA / Global",
    deliveryTime: "5 – 15 minutes",
    overview:
      "Fast Free Fire Diamonds sent directly to your Garena Player UID. Safe top-up with nickname verification before you pay in Ethiopian Birr.",
    steps: [
      "Choose your Diamonds bundle above.",
      "Type your Free Fire Player UID and tap Verify to confirm your account name.",
      "Tap Buy now — Diamonds are credited straight to your account while you track order status live."
    ],
    reviews: [
      {
        id: "r-ff-1",
        author: "Kaleb S.",
        date: "3 days ago",
        rating: 5,
        comment: "310 Diamonds landed in my account super fast. Loved seeing my player name confirmed before paying."
      },
      {
        id: "r-ff-2",
        author: "Samuel T.",
        date: "1 week ago",
        rating: 5,
        comment: "Paid with CBE transfer to my wallet and bought immediately. Zero hassle."
      }
    ]
  },
  "xbox-gpu": {
    views: "1.5k",
    sold: "290+",
    rating: 5.0,
    reviewCount: 53,
    warranty: "Full 30-day key guarantee",
    region: "Global Key",
    deliveryTime: "Instant (automated)",
    overview:
      "Unlock hundreds of console, PC, and cloud games plus EA Play and online multiplayer for 1 full month. Your 25-character digital redeem code appears instantly after checkout.",
    steps: [
      "Complete checkout with your BirrDrop ETB wallet.",
      "Copy your 25-character code immediately from your Orders tab.",
      "Redeem at redeem.microsoft.com or directly inside the Xbox Store on console or PC."
    ],
    reviews: [
      {
        id: "r-xb-1",
        author: "Natnael G.",
        date: "1 day ago",
        rating: 5,
        comment: "Code popped up right after clicking Buy now. Redeemed on my Series S without any issue."
      },
      {
        id: "r-xb-2",
        author: "Hana D.",
        date: "6 days ago",
        rating: 5,
        comment: "Instant code delivery and fair ETB pricing. Much easier than hunting for USD cards."
      }
    ]
  },
  "psn-10": {
    views: "1.3k",
    sold: "240+",
    rating: 5.0,
    reviewCount: 41,
    warranty: "Unused official key guarantee",
    region: "United States (US PSN)",
    deliveryTime: "Instant (automated)",
    overview:
      "Official $10 PlayStation Store digital voucher for US-region PSN accounts. Top up your PlayStation Wallet instantly for games, DLC, or PS Plus.",
    steps: [
      "Purchase using your BirrDrop ETB balance.",
      "Copy your 12-digit PSN voucher code from your Orders tab.",
      "Open PlayStation Store → Redeem Codes on PS4, PS5, or store.playstation.com and enter the code."
    ],
    reviews: [
      {
        id: "r-psn-1",
        author: "Elias B.",
        date: "4 days ago",
        rating: 5,
        comment: "Worked instantly on my US PS5 account. Received the code in 2 seconds."
      },
      {
        id: "r-psn-2",
        author: "Robel H.",
        date: "2 weeks ago",
        rating: 5,
        comment: "Clean, instant, and legit code. Will definitely buy again."
      }
    ]
  },
  "steam-10": {
    views: "1.6k",
    sold: "310+",
    rating: 4.9,
    reviewCount: 48,
    warranty: "Unused official key guarantee",
    region: "USD Steam Wallet",
    deliveryTime: "Instant (automated)",
    overview:
      "Add $10 directly to your Steam Wallet for PC games, in-game items, and seasonal sales. Delivered automatically as a ready-to-redeem digital key.",
    steps: [
      "Tap Buy now with your ETB wallet balance.",
      "Copy your digital Steam Wallet key straight from your Orders tab.",
      "In Steam, go to Games → Redeem a Steam Wallet Code and paste your key."
    ],
    reviews: [
      {
        id: "r-stm-1",
        author: "Abel W.",
        date: "3 days ago",
        rating: 5,
        comment: "Instant Steam key delivery right in the Orders tab. Redeemed smoothly for the weekend sale."
      },
      {
        id: "r-stm-2",
        author: "Mikiyas F.",
        date: "1 week ago",
        rating: 5,
        comment: "Super convenient paying in Birr with Telebirr."
      }
    ]
  },
  "canva-pro": {
    views: "2.1k",
    sold: "430+",
    rating: 5.0,
    reviewCount: 64,
    warranty: "Full 30-day access warranty",
    region: "Worldwide (Personal Email)",
    deliveryTime: "5 – 20 minutes",
    overview:
      "Full Canva Pro access activated on your own personal Canva account via official Team Invite — keep all your designs private while unlocking premium templates, Magic Resize, and Brand Kits.",
    steps: [
      "Enter the email address linked to your Canva account and tap Verify.",
      "Complete checkout with your ETB wallet.",
      "Accept the Canva Pro team invitation emailed to you (usually within 5–20 minutes)."
    ],
    reviews: [
      {
        id: "r-cv-1",
        author: "Sara M.",
        date: "2 days ago",
        rating: 5,
        comment: "Got the Canva Pro invite on my personal email in 10 minutes. All Pro templates unlocked right away!"
      },
      {
        id: "r-cv-2",
        author: "Tigist A.",
        date: "1 week ago",
        rating: 5,
        comment: "Amazing value in ETB for designers in Ethiopia. Works smoothly all month."
      }
    ]
  },
  "gemini-pro-3m": {
    useRealStats: true,
    warranty: "Full 3-month activation guarantee",
    region: "Global Google Account",
    deliveryTime: "Automated (3 – 12 minutes)",
    overview:
      "3 full months of Google Gemini Pro + 2 TB Google One cloud storage activated automatically on your own Google account. Track your live queue position and ETA in real time — your password and 2FA credentials are permanently deleted the moment activation finishes or fails.",
    steps: [
      "Ensure 2-Step Verification (2FA) is enabled on your Google account and that no active Google One plan or payment profile is attached.",
      "Enter your Google email, password, and either your Base32 Authenticator Secret Key or two distinct 8-digit backup codes above.",
      "Tap Buy Now — track live queue position & ETA in your Orders tab. If anything fails, your 850 ETB payment is refunded automatically."
    ],
    reviews: []
  },
  "chatgpt-plus": {
    views: "2.8k",
    sold: "590+",
    rating: 4.9,
    reviewCount: 86,
    warranty: "Full 30-day uptime warranty",
    region: "Worldwide",
    deliveryTime: "10 – 25 minutes",
    overview:
      "Priority access to ChatGPT Plus with faster responses, file uploads, data analysis, and image generation. Activated on your email with full 30-day support.",
    steps: [
      "Enter your email address and tap Verify.",
      "Place your order using your BirrDrop wallet balance.",
      "Check your Orders tab and email inbox for your activation confirmation and login/workspace note."
    ],
    reviews: [
      {
        id: "r-gpt-1",
        author: "Meron K.",
        date: "1 day ago",
        rating: 5,
        comment: "Activated fast and admin sent a clear note right in my Orders page. Worth every birr."
      },
      {
        id: "r-gpt-2",
        author: "Nahom Z.",
        date: "5 days ago",
        rating: 5,
        comment: "Reliable for coding and university projects. Zero downtime so far."
      }
    ]
  },
  "netflix-4k": {
    views: "2.3k",
    sold: "470+",
    rating: 4.9,
    reviewCount: 79,
    warranty: "Full 30-day replacement warranty",
    region: "Worldwide (Works in Ethiopia)",
    deliveryTime: "10 – 25 minutes",
    overview:
      "Enjoy Ultra HD 4K HDR streaming on your own private, PIN-locked Netflix profile for 1 full month — works on Smart TV, phone, tablet, and laptop.",
    steps: [
      "Enter your email address and verify it above.",
      "Complete checkout with your BirrDrop ETB wallet.",
      "Receive your private profile login & PIN directly in your Orders tab and email."
    ],
    reviews: [
      {
        id: "r-nf-1",
        author: "Biniyam L.",
        date: "2 days ago",
        rating: 5,
        comment: "Private PIN-locked 4K profile delivered cleanly in 12 minutes. Streams crystal clear on my TV."
      },
      {
        id: "r-nf-2",
        author: "Rahel T.",
        date: "6 days ago",
        rating: 5,
        comment: "Third month renewing through BirrDrop. Always fast and responsive support."
      }
    ]
  }
};

const SECTION_HEADING_EXACT = new Set([
  "activation instructions",
  "delivery and activation",
  "links",
  "base url",
  "features",
  "benefits",
  "requirements",
  "important",
  "important information",
  "how to log in",
  "how to activate",
  "delivery format",
  "account requirement",
  "check the remaining quota and expiration date"
]);

function isHeadingLine(line) {
  const clean = line.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "").trim();
  if (!clean || clean.length > 72) return false;
  if (/^https?:\/\//i.test(clean)) return false;
  if (/^[•\-*]\s+/.test(clean) || /^(\d+[.)]|[\d]\uFE0F?\u20E3)\s+/.test(clean)) return false;
  if (clean.endsWith(":") && clean.length <= 52 && !/^https?:/i.test(clean)) return true;
  if (SECTION_HEADING_EXACT.has(clean.toLowerCase())) return true;
  if (clean.length >= 6 && clean.length <= 44 && clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    return true;
  }
  return false;
}

function isCalloutLine(line) {
  return /^(⚠️|⚠|no warranty\b|do not change\b|important:|⚠️\s*important)/i.test(line.trim());
}

/**
 * Turn raw multi-line (or imported supplier) descriptions into structured
 * headings, bullet lists, numbered steps, callouts, and paragraphs so the
 * "About this product" card is clean and easy to scan on mobile.
 */
export function parseDescriptionBlocks(rawText, productName = "") {
  const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!text) return { blocks: [], hasSteps: false };

  const rawLines = text.split("\n").map((l) => l.trim());
  const normalizedName = String(productName || "").trim().toLowerCase();

  // Drop leading empty lines or a first line that merely repeats the product title
  let start = 0;
  while (start < rawLines.length && !rawLines[start]) start++;
  if (
    start < rawLines.length &&
    normalizedName &&
    rawLines[start].toLowerCase() === normalizedName
  ) {
    start++;
    while (start < rawLines.length && !rawLines[start]) start++;
  }

  const blocks = [];
  let hasSteps = false;
  let i = start;

  while (i < rawLines.length) {
    const line = rawLines[i];
    if (!line) {
      i++;
      continue;
    }

    // Bullet list items (•, -, *)
    if (/^[•\-*]\s+/.test(line)) {
      const items = [];
      while (i < rawLines.length && /^[•\-*]\s+/.test(rawLines[i])) {
        items.push(rawLines[i].replace(/^[•\-*]\s+/, "").trim());
        i++;
      }
      blocks.push({ type: "bullets", items });
      continue;
    }

    // Numbered steps (1., 2), or emoji keycaps 1️⃣, 2️⃣)
    if (/^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/.test(line)) {
      const items = [];
      while (i < rawLines.length && /^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/.test(rawLines[i])) {
        items.push(rawLines[i].replace(/^(\d+[.)]|[1-9]\uFE0F?\u20E3)\s+/, "").trim());
        i++;
      }
      hasSteps = true;
      blocks.push({ type: "steps", items });
      continue;
    }

    // Important / warning / warranty callouts (unless it's a heading like "⚠️ IMPORTANT:")
    if (isCalloutLine(line) && !line.trim().endsWith(":")) {
      blocks.push({ type: "callout", text: line.replace(/^⚠️?\s*/, "").trim() });
      i++;
      continue;
    }

    // Section heading
    if (isHeadingLine(line)) {
      const cleanHeading = line.replace(/:$/, "").trim();
      const isWarnHeading = /^⚠️?\s*important/i.test(cleanHeading) || /^only for new/i.test(cleanHeading);
      blocks.push({ type: "heading", text: cleanHeading, warn: isWarnHeading });
      i++;
      continue;
    }

    // Key: Value single-line spec (e.g. "Quota: 50M tokens", "Validity: 2 days")
    const kvMatch = line.match(/^([A-Za-z][A-Za-z0-9 /&-]{1,26}):\s+(.+)$/);
    if (kvMatch && !/^https?$/i.test(kvMatch[1])) {
      const pairs = [];
      while (i < rawLines.length) {
        const m = rawLines[i].match(/^([A-Za-z][A-Za-z0-9 /&-]{1,26}):\s+(.+)$/);
        if (!m || /^https?$/i.test(m[1])) break;
        pairs.push({ label: m[1].trim(), value: m[2].trim() });
        i++;
      }
      blocks.push({ type: "kv", pairs });
      continue;
    }

    // Regular paragraph
    blocks.push({ type: "paragraph", text: line });
    i++;
  }

  return { blocks, hasSteps };
}

function formatReviewDate(rev) {
  if (rev?.date) return String(rev.date);
  if (rev?.createdAt) {
    try {
      return new Date(rev.createdAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric"
      });
    } catch {
      return "";
    }
  }
  return "Verified";
}

function normalizeRealReviews(product) {
  const raw = Array.isArray(product?.stats?.reviews)
    ? product.stats.reviews
    : Array.isArray(product?.reviews)
    ? product.reviews
    : [];
  return raw
    .filter((r) => r && (r.comment || r.text || r.rating))
    .map((r, idx) => ({
      id: r.id || `real-${product.id}-${idx}`,
      author: String(r.author || r.buyerName || r.username || "BirrDrop Buyer").trim(),
      date: formatReviewDate(r),
      rating: Math.max(1, Math.min(5, Number(r.rating || 5))),
      comment: String(r.comment || r.text || "").trim(),
      verified: true
    }));
}

function resolveStatsAndReviews(product, seedMeta = null, defaultSeedReviews = []) {
  const liveStats = product?.stats || null;
  const liveViews = Number(liveStats?.views ?? 0);
  const liveSold = Number(liveStats?.sold ?? 0);
  const realReviews = normalizeRealReviews(product);

  // 1. Always prioritize real verified reviews from the database first.
  if (realReviews.length > 0) {
    const avg =
      typeof liveStats?.rating === "number"
        ? liveStats.rating
        : Number(
            (
              realReviews.reduce((sum, r) => sum + Number(r.rating || 5), 0) /
              realReviews.length
            ).toFixed(1)
          );
    return {
      useRealStats: true,
      views: String(liveViews),
      sold: String(liveSold),
      rating: avg,
      reviewCount: Number(liveStats?.reviewCount ?? realReviews.length),
      reviews: realReviews,
      usingFallbackSeedReviews: false
    };
  }

  // 2. If no real reviews exist yet, only use isolated seed reviews when the config flag is enabled.
  const seedReviews = Array.isArray(seedMeta?.reviews) && seedMeta.reviews.length > 0
    ? seedMeta.reviews
    : defaultSeedReviews;

  if (ENABLE_FALLBACK_SEED_REVIEWS && !seedMeta?.useRealStats && seedReviews.length > 0) {
    return {
      useRealStats: false,
      views: seedMeta?.views || String(liveViews),
      sold: seedMeta?.sold || String(liveSold),
      rating: seedMeta?.rating ?? 5.0,
      reviewCount: seedMeta?.reviewCount ?? seedReviews.length,
      reviews: seedReviews,
      usingFallbackSeedReviews: true
    };
  }

  // 3. Default honest live state (no fake/mock reviews shown).
  return {
    useRealStats: true,
    views: String(liveViews),
    sold: String(liveSold),
    rating: null,
    reviewCount: 0,
    reviews: [],
    usingFallbackSeedReviews: false
  };
}

export function getProductDetails(product) {
  const known = PRODUCT_META[product.id];
  const isInstant = product.deliveryType === "Instant Code";
  const needsId = Boolean(product.requiresId ?? product.inputType !== "none");

  if (known) {
    const statsBlock = resolveStatsAndReviews(product, known, []);
    return {
      ...known,
      ...statsBlock,
      specs: [
        { label: "Delivery format", value: product.deliveryType || "Digital Delivery" },
        { label: "Region", value: product.region || known.region },
        { label: "Warranty", value: known.warranty },
        { label: "Estimated time", value: known.deliveryTime }
      ]
    };
  }

  if (product.fulfillmentType === "auto_cheaptools" || product.cheaptoolsVariantId) {
    const statsBlock = resolveStatsAndReviews(product, { useRealStats: true }, []);
    return {
      ...statsBlock,
      warranty: "Verified digital delivery",
      region: product.region || "Global",
      deliveryTime: "Instant (automated)",
      overview:
        product.description ||
        `${product.name} — instant automated delivery straight to your BirrDrop Orders tab.`,
      specs: [
        { label: "Delivery format", value: product.deliveryType || "Instant Code" },
        { label: "Fulfillment", value: "Automated Instant Delivery" },
        { label: "Estimated time", value: "Instant (seconds)" }
      ],
      steps: [
        "Complete checkout with your BirrDrop ETB wallet.",
        "Your delivered code or credential appears immediately in your Orders tab.",
        "Tap Copy to use or redeem your credential right away."
      ]
    };
  }

  const fallbackSeedReviews = [
    {
      id: `r-${product.id}-1`,
      author: "Yared T.",
      date: "3 days ago",
      rating: 5,
      comment: "Fast delivery and super easy checkout using my BirrDrop ETB wallet."
    },
    {
      id: `r-${product.id}-2`,
      author: "Selamawit G.",
      date: "1 week ago",
      rating: 5,
      comment: needsId
        ? "Account verification worked cleanly and my order was fulfilled right on time."
        : "Got my code right away in the Orders tab with zero waiting."
    }
  ];

  const statsBlock = resolveStatsAndReviews(
    product,
    { views: "840", sold: "120+", rating: 5.0, reviewCount: 18, reviews: fallbackSeedReviews },
    fallbackSeedReviews
  );

  return {
    ...statsBlock,
    warranty: "Full BirrDrop delivery guarantee",
    region: product.region || "Global / Ethiopia supported",
    deliveryTime: isInstant ? "Instant (automated)" : "5 – 20 minutes",
    overview:
      product.description ||
      `${product.name} delivered quickly in Ethiopian Birr with verified checkout and live order tracking.`,
    specs: [
      { label: "Delivery format", value: product.deliveryType || "Digital Delivery" },
      { label: "Region", value: product.region || "Global / Ethiopia supported" },
      { label: "Warranty", value: "Full delivery guarantee" },
      { label: "Estimated time", value: isInstant ? "Instant (automated)" : "5 – 20 minutes" }
    ],
    steps: isInstant
      ? [
          "Select your package above and complete checkout with your ETB wallet.",
          "Your digital redeem code appears automatically in your Orders tab.",
          "Copy and redeem the code inside the target store or app."
        ]
      : [
          "Select your package above.",
          `Enter your ${product.inputLabel || "Account ID"} and tap Verify before buying.`,
          "Track live progress (Placed → Processing → Delivered) directly in your Orders tab."
        ]
  };
}
