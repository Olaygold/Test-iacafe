const VERSION = 'iacafe-offline-15';
self.addEventListener('install', (event) =>
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(['/offline.html', '/style.css', '/fonts/dm-sans.woff2']))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key.startsWith('iacafe-') && key !== VERSION).map((key) => caches.delete(key)),
        ),
      )
      .then(() => clients.claim()),
  ),
);
self.addEventListener('fetch', (event) => {
  const r = event.request,
    url = new URL(r.url);
  if (
    r.method === 'GET' &&
    url.origin === location.origin &&
    ['/style.css', '/fonts/dm-sans.woff2'].includes(url.pathname)
  ) {
    event.respondWith(fetch(r).catch(() => caches.open(VERSION).then((cache) => cache.match(url.pathname))));
    return;
  }
  if (
    r.method !== 'GET' ||
    r.mode !== 'navigate' ||
    url.origin !== location.origin ||
    /^\/(admin|api|devapi|webhooks)(\/|$)/.test(url.pathname)
  )
    return;
  event.respondWith(fetch(r).catch(() => caches.open(VERSION).then((cache) => cache.match('/offline.html'))));
});
// Handle incoming push messages
self.addEventListener('push', (event) => {
  if (!event.data) return;

  const data = event.data.json();

  const options = {
    body: data.body || 'New notification',
    icon: data.icon || '/icons/icon-192x192.png',
    badge: data.badge || '/icons/icon-192x192.png',
    tag: data.tag || 'default',
    requireInteraction: data.requireInteraction || false,
    renotify: data.renotify || false,
    silent: data.silent || false,
    actions: data.actions || [],
    data: {
      url: data.url || '/',
      ...data.payload,
    },
  };

  event.waitUntil(self.registration.showNotification(data.title || 'iACafe', options));
});

// Handle notification clicks
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const url = new URL(event.notification.data?.url || '/', location.origin);
  const notificationData = { url: url.origin === location.origin ? url.href : location.origin };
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
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url === notificationData.url && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(notificationData.url);
      }
    }),
  );
});

// Handle notification close (dismissed without clicking)
self.addEventListener('notificationclose', (event) => {
  console.log('Notification closed:', event.notification.tag);
});
