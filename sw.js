/* Kinetic Motion Lab — service worker (network-first so updates land, cache for offline). */
const CACHE = "kinetic-shell-v2";
const MODEL_CACHE = "kinetic-models-v1";
const MODEL_HOSTS = new Set([
  "cdn.jsdelivr.net",
  "storage.googleapis.com",
  "tfhub.dev",
  "www.kaggle.com",
]);

const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./assets/fonts/bricolage-grotesque-latin.woff2",
  "./assets/fonts/jetbrains-mono-latin.woff2",
  "./assets/icons/favicon.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
  "./js/signal.js",
  "./js/store.js",
  "./js/stage.js",
  "./js/camera.js",
  "./js/detector.js",
  "./js/app.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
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
            .filter((key) => key !== CACHE && key !== MODEL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic" && response.status === 200) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (fallbackUrl) {
      const fallback = await cache.match(fallbackUrl);
      if (fallback) return fallback;
    }
    throw error;
  }
}

/** Best-effort cache-first for the recognition library and model shards. */
async function cacheFirstExternal(request) {
  const cache = await caches.open(MODEL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    if (MODEL_HOSTS.has(url.hostname) && request.mode !== "navigate") {
      event.respondWith(cacheFirstExternal(request));
    }
    return;
  }
  if (request.headers.has("range")) return;
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, "./index.html"));
    return;
  }
  event.respondWith(networkFirst(request));
});
