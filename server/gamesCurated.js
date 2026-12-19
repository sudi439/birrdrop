/**
 * Curated "Games & Passes" allowlist & Ethiopia demand ordering for BirrDrop.
 * Strictly scopes ONLY "Game Currencies" and "Game Passes" products to the
 * approved FazerCards slugs below. NEVER touches "Subscriptions" / AI / software tools.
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
  // =========================================================================
  // Tier 1 — Featured & Top Priority (Ordered by demand in Ethiopia)
  // =========================================================================
  // 1. PUBG Mobile
  { slug: "pubg_mobile_auto", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Auto)", region: "Global" },
  { slug: "pubg_mobile_manual", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Manual)", region: "Global" },
  { slug: "pubg_mobile_reserve", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile (Reserve)", region: "Global" },
  { slug: "pubg_mobile", tier: 1, groupKey: "pubg", displayName: "PUBG Mobile Gift Code", region: "Global" },

  // 2. Free Fire
  { slug: "garena_free_fire_global", tier: 1, groupKey: "free-fire", displayName: "Free Fire (Global)", region: "Global" },
  { slug: "free_fire_mena", tier: 1, groupKey: "free-fire", displayName: "Free Fire (MENA)", region: "MENA" },

  // 3. Mobile Legends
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
  { slug: "minecraft_java_bedrock_global", tier: 1, groupKey: "minecraft", displayName: "Minecraft Java & Bedrock (Global)", region: "Global" },

  // 11. Razer Gold
  { slug: "razer_gold_global", tier: 1, groupKey: "razer-gold", displayName: "Razer Gold (Global)", region: "Global" },

  // 12. Xbox Game Pass
  { slug: "xbox_game_pass_mena", tier: 1, groupKey: "xbox", displayName: "Xbox Game Pass (MENA)", region: "MENA" },

  // =========================================================================
  // Tier 2 — Secondary Popular Titles (Below Tier 1 / under "See all")
  // =========================================================================
  { slug: "8_ball_pool", tier: 2, groupKey: "8-ball-pool", displayName: "8 Ball Pool", region: "Global" },
  { slug: "arena_breakout", tier: 2, groupKey: "arena-breakout", displayName: "Arena Breakout", region: "Global" },
  { slug: "arena_breakout_infinite", tier: 2, groupKey: "arena-breakout", displayName: "Arena Breakout: Infinite", region: "Global" },
  { slug: "delta_force", tier: 2, groupKey: "delta-force", displayName: "Delta Force", region: "Global" },
  { slug: "delta_force_steam_global", tier: 2, groupKey: "delta-force", displayName: "Delta Force Coins (Steam Global)", region: "Global" },
  { slug: "honor_of_kings", tier: 2, groupKey: "honor-of-kings", displayName: "Honor of Kings", region: "Global" },
  { slug: "honor_of_kings_token_global", tier: 2, groupKey: "honor-of-kings", displayName: "Honor of Kings Token (Global)", region: "Global" },
  { slug: "farlight_84", tier: 2, groupKey: "farlight-84", displayName: "Farlight 84", region: "Global" },
  { slug: "honkai_star_rail_global", tier: 2, groupKey: "honkai", displayName: "Honkai: Star Rail (Global)", region: "Global" },
  { slug: "zenless_zone_zero_global", tier: 2, groupKey: "zenless", displayName: "Zenless Zone Zero (Global)", region: "Global" },
  { slug: "wuthering_waves", tier: 2, groupKey: "wuthering", displayName: "Wuthering Waves", region: "Global" },
  { slug: "goddess_of_victory_nikke", tier: 2, groupKey: "nikke", displayName: "Goddess of Victory: NIKKE", region: "Global" },
  { slug: "magic_chess_gogo_global", tier: 2, groupKey: "magic-chess", displayName: "Magic Chess Go Go (Global)", region: "Global" },
  { slug: "yalla_ludo", tier: 2, groupKey: "yalla-ludo", displayName: "Yalla Ludo", region: "Global" },
  { slug: "yalla_ludo_gold", tier: 2, groupKey: "yalla-ludo", displayName: "Yalla Ludo (Gold)", region: "Global" },
  { slug: "yalla_ludo_diamond", tier: 2, groupKey: "yalla-ludo", displayName: "Yalla Ludo (Diamond)", region: "Global" },
  { slug: "pubg_new_state", tier: 2, groupKey: "pubg-new-state", displayName: "PUBG: New State", region: "Global" },
  { slug: "new_state_mobile_global", tier: 2, groupKey: "pubg-new-state", displayName: "New State Mobile (Global)", region: "Global" },
  { slug: "marvel_rivals", tier: 2, groupKey: "marvel-rivals", displayName: "Marvel Rivals", region: "Global" },
  { slug: "overwatch_coins_global", tier: 2, groupKey: "overwatch", displayName: "Overwatch Coins (Global)", region: "Global" },
  { slug: "exitlag_gift_card_tier_1_global", tier: 2, groupKey: "game-boosters", displayName: "ExitLag Tier 1 (Global)", region: "Global" },
  { slug: "exitlag_gift_card_tier_2_global", tier: 2, groupKey: "game-boosters", displayName: "ExitLag Tier 2 (Global)", region: "Global" },
  { slug: "exitlag_gift_card_tier_3_global", tier: 2, groupKey: "game-boosters", displayName: "ExitLag Tier 3 (Global)", region: "Global" },
  { slug: "gearup_booster_pc_global", tier: 2, groupKey: "game-boosters", displayName: "GearUP Booster PC (Global)", region: "Global" }
];

export const CURATED_GAME_SLUGS = CURATED_GAME_ENTRIES.map((e) => e.slug);

export const CURATED_GAME_MAP = new Map(
  CURATED_GAME_ENTRIES.map((entry, idx) => [entry.slug, { ...entry, order: idx + 1 }])
);

export function isGameCategory(category) {
  return category === "Game Currencies" || category === "Game Passes";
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
 * Curates storefront products:
 * - Leaves ALL non-game products (Subscriptions / AI / software tools) 100% untouched.
 * - Filters "Game Currencies" & "Game Passes" strictly to the 47 curated FazerCards slugs.
 * - Excludes all Auto Via Login SKUs and uncurated/low-demand titles.
 * - Normalizes region labels on titles and orders games by Tier 1 -> Tier 2 Ethiopia demand.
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
    if (!spec) {
      hiddenGamesCount++;
      continue;
    }

    curatedGames.push({
      ...p,
      name: spec.displayName || p.name,
      region: spec.region || p.region || "Global",
      curatedTier: spec.tier,
      curatedOrder: spec.order
    });
  }

  curatedGames.sort((a, b) => (a.curatedOrder || 999) - (b.curatedOrder || 999));

  return {
    products: [...curatedGames, ...otherProducts],
    curatedGamesCount: curatedGames.length,
    hiddenGamesCount
  };
}
