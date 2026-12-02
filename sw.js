// Offline support. App files: served from cache, refreshed in the background
// (a new version shows up the launch after it is published).
// Font slices from jsDelivr: cached on first use, then served from cache.
const CACHE = "peekaboo-v4";
const FONT_CACHE = "peekaboo-fonts-v1";
const APP_FILES = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/app.js",
  "./js/core.js",
  "./js/store.js",
  "./js/sync.js",
  "./js/remote.js",
  "./js/config.js",
  "./js/vendor/supabase.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./sample/characters.txt",
  "./sample/english-words.txt",
];

self.addEventListener("install", (event) => {
  // File by file, so one missing file (e.g. js/config.js in a local checkout) doesn't stop the install.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.all(APP_FILES.map((f) => c.add(f).catch(() => console.warn("not cached:", f)))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.hostname === "cdn.jsdelivr.net") {
    event.respondWith(
      caches.open(FONT_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (url.origin !== self.location.origin) return;
  const cacheP = caches.open(CACHE);
  const network = cacheP.then((cache) =>
    fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }),
  );
  event.respondWith(
    cacheP.then((cache) => cache.match(req, { ignoreSearch: true })).then((hit) => hit || network),
  );
  event.waitUntil(network.catch(() => {}));
});
