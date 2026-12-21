/* Jar2Wasm service worker — offline cache for the app shell and samples.
 * Strategy: cache-first for immutable assets (/_next/static/, /samples/),
 * network-first with cache fallback for pages. Bump CACHE_VERSION to
 * invalidate. Everything cached is same-origin and already public; user
 * files are never cached (they are read via FileReader in-memory only).
 */
const CACHE_VERSION = "jar2wasm-v3";
const CORE_URLS = [
  "/",
  "/docs",
  "/about",
  "/features",
  "/updates",
  "/history",
  "/projects",
  "/compare",
  "/samples/hello.jar",
  "/samples/loop.jar",
  "/samples/shapes.jar",
  "/samples/concat.jar",
  "/samples/resources.jar",
  "/samples/classlib.jar",
  "/samples/trycatch.jar",
  "/samples/collections.jar",
  "/samples/native.jar",
  "/samples/wasm-app.zip",
  "/samples/project.zip",
  "/samples/invalid.jar",
  "/samples/maven-project.zip",
  "/samples/gradle-project.zip",
  "/samples/nested.jar",
  "/samples/apis.jar",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      // one bad URL must not abort the whole precache
      await Promise.allSettled(CORE_URLS.map((u) => cache.add(u)));
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isImmutable = url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/samples/");
  if (isImmutable) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // pages/documents: network-first, fall back to cache when offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && req.mode === "navigate") {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => undefined);
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        return caches.match("/", { ignoreSearch: true });
      }),
  );
});
