const CACHE_NAME = "urc-app-shell-v1";
const APP_SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

function isBypassPath(pathname) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/ws" ||
    pathname.startsWith("/ws/")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Never intercept non-GET requests or authenticated requests.
  if (request.method !== "GET" || request.headers.has("Authorization")) {
    return;
  }

  const url = new URL(request.url);

  // Pass cross-origin requests (e.g. Multi-PC LAN probes) and live API/WS straight to network.
  if (url.origin !== self.location.origin || isBypassPath(url.pathname)) {
    return;
  }

  // Serve app shell cache-first on navigation so Home Screen launch works even when original host is offline.
  // Normalize cache key to /index.html so query parameters (such as ?pair=<code>) are never cached.
  if (request.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = (await cache.match("/index.html")) || (await cache.match("/"));
        if (cached) {
          return cached;
        }
        const response = await fetch(request);
        if (response && response.ok && response.type === "basic") {
          await cache.put("/index.html", response.clone());
        }
        return response;
      }),
    );
    return;
  }

  // Cache-first for same-origin static shell & Vite /assets/* bundles.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response && response.ok && response.type === "basic") {
        await cache.put(request, response.clone());
      }
      return response;
    }),
  );
});
