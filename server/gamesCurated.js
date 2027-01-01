/**
 * Curated "Games & Passes" TOP 10 allowlist & Ethiopia demand ordering for BirrDrop.
 * Strictly scopes ONLY "Game Currencies" and "Game Passes" products to the
 * 21 approved Top-10 FazerCards slugs below. NEVER touches "Subscriptions" / AI / software tools.
 */

export const BLOCKED_LOGIN_SLUGS = new Set([
  "arknight_endfield_login",
  "genshin_impact_login",
  "love_and_deepspace_login",
  "mongil_star_dive",
  "neverness_to_everness_login",
  "solo_leveling_arise_login",
  "tower_of_fantasy_login"
]);

export const CURATED_GAME_ENTRIES = [
  // 1. PUBG Mobile
  { slug: "pubg_mobile_auto", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Auto)", region: "Global" },
  { slug: "pubg_mobile_manual", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Manual)", region: "Global" },
  { slug: "pubg_mobile_reserve", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Reserve)", region: "Global" },
  { slug: "pubg_mobile", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile Gift Code", region: "Global" },

  // 2. Free Fire
  { slug: "garena_free_fire_global", tier: 1, groupKey: "free-fire", displayName: "Free Fire (Global)", region: "Global" },
  { slug: "free_fire_mena", tier: 1, groupKey: "free-fire", displayName: "Free Fire (MENA)", region: "MENA" },

  // 3. Mobile Legends: Bang Bang
  { slug: "mobile_legends_global", tier: 1, groupKey: "mobile-legends", displayName: "Mobile Legends (Global)", region: "Global" },
  { slug: "mobile_legends_exclusive", tier: 1, groupKey: "mobile-legends", displayName: "Mobile Legends (Exclusive)", region: "Global" },
  { slug: "mobile_legends_special", tier: 1, groupKey: "mobile-legends", displayName: "Mobile Legends (Special)", region: "Global" },
  { slug: "mobile_legends_voucher_global", tier: 1, groupKey: "mobile-legends", displayName: "Mobile Legends Voucher (Global)", region: "Global" },

  // 4. Blood Strike
  { slug: "blood_strike", tier: 1, groupKey: "blood-strike", displayName: "Blood Strike (Global)", region: "Global" },
  { slug: "blood_strike_mena", tier: 1, groupKey: "blood-strike", displayName: "Blood Strike (MENA)", region: "MENA" },

  // 5. Roblox (Global only; excludes roblox_dk)
  { slug: "roblox_global", tier: 1, groupKey: "roblox", displayName: "Roblox (Global)", region: "Global" },

  // 6. Valorant VP (BH / BY / KW vouchers with explicit region labels)
  { slug: "valorant_bh", tier: 1, groupKey: "valorant", displayName: "Valorant VP (BH Region)", region: "BH" },
  { slug: "valorant_by", tier: 1, groupKey: "valorant", displayName: "Valorant VP (BY Region)", region: "BY" },
  { slug: "valorant_kw", tier: 1, groupKey: "valorant", displayName: "Valorant VP (KW Region)", region: "KW" },

  // 7. Genshin Impact (Global UID only; excludes genshin_impact_login)
  { slug: "genshin_impact_global", tier: 1, groupKey: "genshin", displayName: "Genshin Impact (Global)", region: "Global" },

  // 8. Steam Wallet
  { slug: "steam_wallet_global", tier: 1, groupKey: "steam", displayName: "Steam Wallet (Global)", region: "Global" },

  // 9. EA SPORTS FC 26
  { slug: "ea_sports_fctm_26_ea_points", tier: 1, groupKey: "ea-fc", displayName: "EA SPORTS FC 26 Points", region: "Global" },

  // 10. Minecraft
  { slug: "minecraft_minecoins", tier: 1, groupKey: "minecraft", displayName: "Minecraft Minecoins", region: "Global" },
  { slug: "minecraft_java_bedrock_global", tier: 1, groupKey: "minecraft", displayName: "Minecraft Java & Bedrock (Global)", region: "Global" }
];

export const CURATED_GAME_SLUGS = CURATED_GAME_ENTRIES.map((e) => e.slug);

export const CURATED_GAME_MAP = new Map(
  CURATED_GAME_ENTRIES.map((entry, idx) => [entry.slug, { ...entry, order: idx + 1 }])
);

export function isGameCategory(category) {
  return (
    category === "Game Top-Ups" ||
    category === "Gift Cards" ||
    category === "Game Currencies" ||
    category === "Game Passes"
  );
}

export function isBlockedLoginSku(product) {
  const slug = String(product?.fazercardsCategoryId || product?.category_id || "")
    .trim()
    .toLowerCase();
  if (slug && (BLOCKED_LOGIN_SLUGS.has(slug) || slug.endsWith("_login"))) {
    return true;
  }
  const name = String(product?.name || product?.title || "");
  return /auto\s+via\s+login/i.test(name);
}

/**
 * Orders storefront products:
 * - Leaves ALL non-game products (Subscriptions / AI / software tools) 100% untouched.
 * - Excludes Auto Via Login (password-based) SKUs.
 * - Keeps EVERY visible game product imported in Admin (never drops visible games like 8 Ball Pool).
 * - Applies normalized flagship titles/regions and Ethiopia demand ordering (1..21) for top games,
 *   followed by all other visible Admin-imported games.
 */
export function curateStorefrontProducts(products = []) {
  const curatedGames = [];
  const otherProducts = [];
  let hiddenGamesCount = 0;

  for (const p of products) {
    if (!p) continue;
    if (!isGameCategory(p.category)) {
      // Strictly untouched: AI & Subscriptions, software tools, etc.
      otherProducts.push(p);
      continue;
    }

    if (isBlockedLoginSku(p)) {
      hiddenGamesCount++;
      continue;
    }

    const slug = String(p.fazercardsCategoryId || "").trim().toLowerCase();
    const spec = CURATED_GAME_MAP.get(slug);
    if (spec) {
      curatedGames.push({
        ...p,
        name: spec.displayName || p.name,
        region: spec.region || p.region || "Global",
        curatedTier: spec.tier,
        curatedOrder: spec.order
      });
    } else {
      curatedGames.push({
        ...p,
        region: p.region || "Global",
        curatedOrder: 900
      });
    }
  }

  curatedGames.sort((a, b) => (a.curatedOrder || 999) - (b.curatedOrder || 999));

  return {
    products: [...curatedGames, ...otherProducts],
    curatedGamesCount: curatedGames.length,
    hiddenGamesCount
  };
}
