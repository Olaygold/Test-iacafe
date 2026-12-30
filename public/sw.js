self.addEventListener("install", e => {
  e.waitUntil(
    caches.open("iacafe-store").then(cache => {
      return cache.addAll([
        "/",
        "/login",
        "/offline.html"
      ]);
    })
  );
});

self.addEventListener("fetch", e => {
  e.respondWith(
    caches.match(e.request).then(response => {
      return response || fetch(e.request);
    }).catch(() => caches.match("/offline.html"))
  );
});
