/* Generated shell cache; __VERSION__ and __PRECACHE__ are filled at build time. */
const VERSION = "__VERSION__";
const SHELL = "rcomp-shell-" + VERSION;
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
        Promise.all(keys.filter((k) => k.startsWith("rcomp-shell-") && k !== SHELL).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

const passthrough = (p) => p.startsWith("/api/") || p.startsWith("/auth/");

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Screenshot URLs (presigned or /raw) and anything cross-origin are never stored.
  if (url.origin !== location.origin || passthrough(url.pathname)) return;

  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).catch(() => caches.open(SHELL).then((c) => c.match("/").then((r) => r || Response.error()))),
    );
    return;
  }

  if (url.pathname.startsWith("/packs/")) {
    e.respondWith(
      caches.open(PACKS).then((c) =>
        c.match(req).then((hit) => {
          const net = fetch(req)
            .then((res) => {
              if (res.ok) c.put(req, res.clone());
              return res;
            })
            .catch(() => hit || Response.error());
          return hit || net;
        }),
      ),
    );
    return;
  }

  e.respondWith(caches.open(SHELL).then((c) => c.match(req).then((hit) => hit || fetch(req))));
});
