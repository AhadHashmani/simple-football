/*
 * Simple Football service worker.
 * Keeps the game playable offline: files are cached as the game loads them.
 * Bump CACHE when you deploy new files.
 */
const CACHE = "rbr-v4";
const MAX_ENTRIES = 2600;
// Files the effects layer needs. They are fetched at install, so the effects
// also work offline after the first visit, even before the worker controls
// the page.
const CORE = [
  "./", "index.html", "site.webmanifest", "js/menu.js", "js/fx.js", "js/render.js", "js/rbr-extras.js",
  "fx/effekseer.min.js", "fx/effekseer.wasm",
  "fx/effects/00_Basic/Simple_Turbulence_Fireworks.efkefc",
  "fx/effects/00_Basic/Texture/Particle01.png",
  "fx/effects/00_Basic/Texture/Particle02.png",
  "fx/effects/celebration/iwai-ume.efkefc",
  "fx/effects/celebration/fbx/iwai.efkmodel",
  "fx/effects/celebration/texture/hana-anime.png",
  "fx/effects/celebration/texture/particle2.png",
  "icons/icon-192.png", "icons/icon-512.png"
];
// The page, the manifest and the hand-edited scripts always try the network
// first, so a new deploy reaches players as soon as they are online.
const NETWORK_FIRST = /(?:\/|\/index\.html|\/menu\.js|\/fx\.js|\/render\.js|\/rbr-extras\.js|\/sw\.js|\/site\.webmanifest)$/i;

self.addEventListener("install", function (event) {
  event.waitUntil((async function () {
    const cache = await caches.open(CACHE);
    await Promise.all(CORE.map(async function (url) {
      try {
        const res = await fetch(new Request(url, { cache: "reload" }));
        if (res && res.ok) await cache.put(url, res);
      } catch (_) { /* The game still loads this file on demand later. */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", function (event) {
  event.waitUntil((async function () {
    const keys = await caches.keys();
    await Promise.all(keys.filter(function (k) { return k.indexOf("rbr-") === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
    await self.clients.claim();
  })());
});

let puts = 0;
async function keep(cache, request, response) {
  try {
    await cache.put(request, response);
    if (++puts % 50 === 0) {
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - MAX_ENTRIES; i++) await cache.delete(keys[i]);
    }
  } catch (_) { /* Storage full or not allowed: the game still runs online. */ }
}

async function networkFirst(request, cache) {
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) keep(cache, request, fresh.clone());
    return fresh;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === "navigate") {
      const shell = await cache.match("./") || await cache.match("index.html");
      if (shell) return shell;
    }
    throw err;
  }
}

async function cacheFirst(request, cache) {
  const hit = await cache.match(request);
  if (hit) return hit;
  const fresh = await fetch(request);
  if (fresh && fresh.ok && (fresh.type === "basic" || fresh.type === "default")) {
    keep(cache, request, fresh.clone());
  }
  return fresh;
}

self.addEventListener("fetch", function (event) {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Audio and video range requests must reach the server directly.
  if (request.headers.has("range")) return;
  event.respondWith((async function () {
    const cache = await caches.open(CACHE);
    if (request.mode === "navigate" || NETWORK_FIRST.test(url.pathname)) {
      return networkFirst(request, cache);
    }
    return cacheFirst(request, cache);
  })());
});
