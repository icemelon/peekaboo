// Offline support.
// App files: fresh when online — fetched from the server (revalidated, so no
// stale browser-cache copy), and the offline copy is refreshed each time. The
// saved copy is used only when the network fails or takes longer than
// NETWORK_TIMEOUT_MS. So a new version shows up on the next launch, and the app
// still opens with no connection.
// Font slices from jsDelivr: cached on first use, then served from cache.
const CACHE = "peekaboo-v7";
const NETWORK_TIMEOUT_MS = 3000;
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
  "./js/version.js",
  "./js/vendor/supabase.js",
  "./js/explain.js",
  "./dict/ecdict-zh.json",
  "./icons/mw-logo-light.png",
  "./icons/mw-logo-dark.png",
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

  // Ask the server (revalidating any HTTP-cached copy) and keep the offline copy current.
  const network = fetch(req, { cache: "no-cache" }).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(req, res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => {})); // finish refreshing the copy even if we answered from it

  event.respondWith(
    (async () => {
      const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS, null));
      const first = await Promise.race([network, timeout]).catch(() => null);
      if (first && first.ok) return first; // online: the latest version
      const saved = await (await caches.open(CACHE)).match(req, { ignoreSearch: true });
      if (saved) return saved; // offline, slow, or a server error: the saved copy
      return first || network; // nothing saved: whatever the network gives (or wait for it)
    })(),
  );
});
