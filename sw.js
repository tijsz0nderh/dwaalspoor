// Service worker: app werkt offline, bekeken kaarttegels blijven bewaard.
const VERSION = "wandelvrij-1.12.0";
const APP = [
  "./", "index.html", "manifest.webmanifest", "css/app.css",
  "js/config.js", "js/app.js", "js/geo.js", "js/gpx.js", "js/store.js", "js/services.js", "js/generator.js",
  "vendor/leaflet/leaflet.js", "vendor/leaflet-rotate/leaflet-rotate.js", "vendor/leaflet/leaflet.css",
  "icons/icon-192.png", "icons/apple-touch-icon.png", "fonts/nunito.woff2"
];
const TILE_CACHE = "wandelvrij-tiles";
const MAX_TILES = 4000; // ± 60–100 MB

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isTile = (url) => /\/\d+\/\d+\/\d+(\.png)?$/.test(url.pathname) &&
  /(tile\.openstreetmap\.org|opentopomap\.org|waymarkedtrails\.org|arcgisonline\.com)$/.test(url.hostname);

let tileCount = 0;
async function trimTiles(cache) {
  if (++tileCount % 100) return;
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((k) => cache.delete(k)));
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;

  // Kaarttegels: eerst cache, anders netwerk (en bewaren).
  if (isTile(url)) {
    e.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const hit = await cache.match(e.request);
        if (hit) return hit;
        try {
          const res = await fetch(e.request);
          if (res.ok || res.type === "opaque") { cache.put(e.request, res.clone()); trimTiles(cache); }
          return res;
        } catch {
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // Eigen bestanden: netwerk eerst (altijd de nieuwste versie), cache als je offline bent.
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
          return res;
        })
        .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
    );
  }
});
