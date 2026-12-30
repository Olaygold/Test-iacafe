
const CACHE_NAME = "iacafe-v1";
const STATIC_ASSETS = [
  "/",
  "/login",
  "/offline.html",
  "/CSS/style.css",
  "/js/app.js",
  "/js/dashboard.js",
  "https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css",
  "https://cdn.jsdelivr.net/npm/bootstrap-icons@1.10.5/font/bootstrap-icons.css",
  "https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js",
  "https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700&display=swap",
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png"
];

// INSTALL
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

// ACTIVATE
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.map((key) => key !== CACHE_NAME && caches.delete(key)))
    )
  );
  self.clients.claim();
});

// FETCH (your existing logic preserved)
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (url.pathname.startsWith("/api/")) {
    return;
  }

  event.respondWith(
    caches.match(req).then(res => res || fetch(req).catch(() => caches.match("/offline.html")))
  );
});

// ==================== PUSH NOTIFICATIONS ====================

// Handle incoming push messages
self.addEventListener("push", (event) => {
  if (!event.data) return;

  const data = event.data.json();
  
  const options = {
    body: data.body || "New notification",
    icon: data.icon || "/icons/icon-192x192.png",
    badge: data.badge || "/icons/icon-72x72.png",
    tag: data.tag || "default",
    requireInteraction: data.requireInteraction || false,
    renotify: data.renotify || false,
    silent: data.silent || false,
    actions: data.actions || [],
    data: {
      url: data.url || "/",
      ...data.payload
    }
  };

  event.waitUntil(
    self.registration.showNotification(data.title || "iACafe", options)
  );
});

// Handle notification clicks
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const notificationData = event.notification.data;
  const action = event.action;

  // Handle action buttons
  if (action === 'open') {
    event.waitUntil(clients.openWindow(notificationData.url));
    return;
  }
  
  if (action === 'close') {
    return;
  }

  // Default: focus existing window or open new
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url === notificationData.url && "focus" in client) {
            return client.focus();
          }
        }
        if (clients.openWindow) {
          return clients.openWindow(notificationData.url);
        }
      })
  );
});

// Handle notification close (dismissed without clicking)
self.addEventListener("notificationclose", (event) => {
  console.log("Notification closed:", event.notification.tag);
});
