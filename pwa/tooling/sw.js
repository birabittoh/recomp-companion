/* Shell cache worker; version and precache list are injected at build time. */
const VERSION = "__VERSION__";
const BASE = "__BASE__";
// Apps sharing a host share its caches: each only drops its own old shells.
const SHELLS = "rcomp-shell" + BASE + "-";
const SHELL = SHELLS + VERSION;
const PACKS = "rcomp-packs";
const PRECACHE = __PRECACHE__;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith(SHELLS) && k !== SHELL).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

const passthrough = (p) => p.startsWith(BASE + "/api/") || p.startsWith(BASE + "/auth/");

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Screenshot URLs (presigned or /raw) and anything cross-origin are never stored.
  if (url.origin !== location.origin || passthrough(url.pathname)) return;

  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).catch(() => caches.open(SHELL).then((c) => c.match(BASE || "/").then((r) => r || Response.error()))),
    );
    return;
  }

  if (url.pathname.startsWith(BASE + "/packs/")) {
    e.respondWith(
      caches.open(PACKS).then((c) =>
        c.match(req).then((hit) => {
          // Past the HTTP cache, or an updated pack would stay hidden for as long as that lasts.
          const net = fetch(req, { cache: "no-cache" })
            .then((res) => {
              if (res.ok) c.put(req, res.clone());
              return res;
            })
            .catch(() => hit || Response.error());
          // Data must match the app: the stored copy is for offline. Pictures show it, then refresh.
          return url.pathname.endsWith(".json") ? net : hit || net;
        }),
      ),
    );
    return;
  }

  e.respondWith(caches.open(SHELL).then((c) => c.match(req).then((hit) => hit || fetch(req))));
});
