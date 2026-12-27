// Minimal pass-through Service Worker enabling Android Chrome native PWA installation
// without caching dynamic API or storefront responses.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", () => {
  // Pass all requests directly to the network so live prices and stock stay fresh.
});
