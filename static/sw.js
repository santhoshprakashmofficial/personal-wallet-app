/* The page: network first, so updates show at once. Versioned files and fonts: cache first, so it opens fast.
   Money data is never cached. */
const C = "wallet-v30";
const SHELL = ["/", "/static/style.css?v=30", "/static/icons.js?v=30", "/static/fx.js?v=30", "/static/app.js?v=30",
  "/static/jakarta-latin.woff2", "/static/jakarta-latin-ext.woff2", "/static/fraunces-latin.woff2", "/static/fraunces-latin-ext.woff2"];
self.addEventListener("install", e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k !== C).map(k => caches.delete(k)))).then(() => clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  const fromNet = () => fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); }
    return r;
  });
  if (u.searchParams.has("v") || u.pathname.endsWith(".woff2"))
    e.respondWith(caches.match(e.request).then(hit => hit || fromNet()));
  else e.respondWith(fromNet().catch(() => caches.match(e.request)));
});
