// Service worker for the installable app. It keeps a copy of the app's own files so the app opens quickly
// and still shows its screens on a weak connection. Seat data (/api) always comes from the server and is
// never cached, so bookings and seat status are never stale.
const CACHE = "mubas-seats-v1";
const SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/planner.js",
  "/inbox.js",
  "/insights.js",
  "/camera-station.js",
  "/vendor/jsQR.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Network first, so a new version on the server is picked up straight away; the saved copy is only a fallback.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api")) return;
  // The camera model files are large and only used on the camera station; leave them to the browser cache.
  if (url.pathname.startsWith("/models/") || url.pathname.includes("coco-ssd") || url.pathname.includes("tf.min")) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || (request.mode === "navigate" ? caches.match("/index.html") : undefined))),
  );
});
