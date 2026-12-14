// Hand-picked marks, tile colours and artwork per product. The artwork lives in
// client/public/images/products/<id>.jpg; if a file is missing the UI falls back
// to the coloured mark.
const BRAND = {
  "pubg-uc": { mark: "UC", badge: "PUBG", bg: "#d9a21b", fg: "#1c1a16" },
  "ff-diamonds": { mark: "FF", badge: "FREE FIRE", bg: "#b8361b", fg: "#fbf8f1" },
  "xbox-gpu": { mark: "XB", badge: "XBOX", bg: "#2f6b3f", fg: "#fbf8f1" },
  "psn-10": { mark: "PS", badge: "PSN", bg: "#2b4a7a", fg: "#fbf8f1" },
  "steam-10": { mark: "ST", badge: "STEAM", bg: "#1c1a16", fg: "#f3ede2" },
  "canva-pro": { mark: "Cv", badge: "CANVA", bg: "#3a8584", fg: "#fbf8f1" },
  "gemini-pro-3m": { mark: "Gm", badge: "GEMINI", bg: "#1d4ed8", fg: "#ffffff" },
  "chatgpt-plus": { mark: "GP", badge: "CHATGPT", bg: "#7b8f5a", fg: "#1c1a16" },
  "netflix-4k": { mark: "N", badge: "NETFLIX", bg: "#6e1d1d", fg: "#fbf8f1" }
};

export function brandFor(product) {
  const known = BRAND[product.id];
  const image = product.imageUrl || `/images/products/${product.id}.jpg`;
  if (known) return { ...known, image };
  const mark = product.name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return { mark, badge: product.name.split(" ")[0].toUpperCase(), bg: "#1c1a16", fg: "#f3ede2", image };
}

// Hero banner slides. `category` is the catalog filter the button jumps to.
export const HERO_SLIDES = [
  {
    id: "games",
    image: "/images/hero/hero-games.jpg",
    bg: "#161820",
    accent: "#ffb300",
    kicker: "Game credit",
    title: "Top up with just a Player ID",
    cta: "Shop top-ups",
    category: "Game Currencies"
  },
  {
    id: "cards",
    image: "/images/hero/hero-cards.jpg",
    bg: "#16191e",
    accent: "#24b456",
    kicker: "Gift cards & passes",
    title: "Codes land in your Orders tab",
    cta: "Shop gift cards",
    category: "Game Passes"
  },
  {
    id: "subs",
    image: "/images/hero/hero-subs.jpg",
    bg: "#181822",
    accent: "#ff4d30",
    kicker: "Subscriptions",
    title: "Canva, ChatGPT and Netflix",
    cta: "Shop subscriptions",
    category: "Subscriptions"
  }
];

// Packages pinned to the "Popular" shelf (matched by package id).
const POPULAR_PACKAGE_IDS = ["gemini-3m-plan", "pubg-325", "ff-310", "xbox-1m", "gpt-1m", "nf-1m"];
const BUDGET_LIMIT_ETB = 600;

export function buildShelves(products) {
  const flat = products.flatMap((product) => product.packages.map((pkg) => ({ product, pkg })));
  const popular = POPULAR_PACKAGE_IDS.map((id) => flat.find((x) => x.pkg.id === id)).filter(Boolean);
  const budget = flat
    .filter((x) => x.pkg.priceEtb <= BUDGET_LIMIT_ETB)
    .sort((a, b) => a.pkg.priceEtb - b.pkg.priceEtb)
    .slice(0, 6);
  return { popular, budget, budgetLimit: BUDGET_LIMIT_ETB };
}
