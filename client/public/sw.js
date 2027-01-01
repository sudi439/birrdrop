// Safe network-first Service Worker for BirrDrop Android TWA & PWA installability.
// Strictly bypasses /api/*, auth redirects, and non-GET requests so live prices,
// stock, wallet balances, orders, and OAuth flows are always fresh from the network.
const CACHE_NAME = "birrdrop-shell-v3";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/.well-known/")) return;

  const isNavigation =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html");

  // Network-first (no-store for HTML navigations so users never stay stuck on an older index.html);
  // cache is used strictly as an offline fallback.
  event.respondWith(
    fetch(isNavigation ? new Request(request, { cache: "no-store" }) : request)
      .then((response) => {
        if (response && response.ok && response.type === "basic" && !isNavigation) {
          const clone = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, clone))
            .catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match("/")))
  );
});
