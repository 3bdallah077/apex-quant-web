const shell = "apex-shell-3";
const precache = ["/offline.html", "/apex.svg", "/icon192.png", "/icon512.png"];

self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(shell)
      .then((c) => c.addAll(precache))
      .then(() => self.skipWaiting()),
  ),
);

self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== shell).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);

self.addEventListener("message", (e) => {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

// Network first, everywhere. The offline page is a fallback for a real network
// failure, never a substitute for a page the network can still serve: serving it
// while the browser is online reads as an outage that is not there.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request, { cache: "no-store" })
        .then((res) => res)
        .catch(() => caches.match("/offline.html")),
    );
    return;
  }

  if (sameOrigin && precache.includes(url.pathname)) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(shell).then((c) => c.put(url.pathname, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(url.pathname)),
    );
  }
});
