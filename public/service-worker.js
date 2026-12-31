const VERSION = 'iacafe-offline-push2';
self.addEventListener('install', (event) =>
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(['/offline.html', '/style.css', '/fonts/dm-sans.woff2']))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('iacafe-offline-') && key !== VERSION)
            .map((key) => caches.delete(key)),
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
    event.respondWith(
      fetch(r).catch(() => caches.open(VERSION).then((cache) => cache.match(url.pathname))),
    );
    return;
  }
  if (
    r.method !== 'GET' ||
    r.mode !== 'navigate' ||
    url.origin !== location.origin ||
    /^\/(admin|api|devapi|webhooks)(\/|$)/.test(url.pathname)
  )
    return;
  event.respondWith(
    fetch(r).catch(() => caches.open(VERSION).then((cache) => cache.match('/offline.html'))),
  );
});
function localLink(path) {
  try {
    const u = new URL(path || '/dashboard', location.origin);
    if (u.origin === location.origin && u.protocol === location.protocol && !u.username && !u.password)
      return u.href;
  } catch {}
  return location.origin + '/dashboard';
}
async function receipt(id, event) {
  if (!id) return;
  try {
    await fetch('/api/push/receipt', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-IA-Push': '2' },
      body: JSON.stringify({ receipt: id, event }),
    });
  } catch {}
}
self.addEventListener('push', (event) =>
  event.waitUntil(
    (async () => {
      let d;
      try {
        d = event.data.json();
      } catch {}
      if (!d || typeof d !== 'object') d = {};
      await self.registration.showNotification(d.title || 'IA Café', {
        body: d.body || 'Open your dashboard to view a new message.',
        icon: '/icons/icon-192x192.png',
        data: { url: localLink(d.url), receipt: d.receipt },
      });
      await receipt(d.receipt, 'shown');
    })(),
  ),
);
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, receipt: id } = event.notification.data || {};
  const target = localLink(url);
  event.waitUntil(
    Promise.all([
      receipt(id, 'opened'),
      (async () => {
        const tabs = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        const same = tabs.find((t) => t.url === target);
        if (same) return same.focus();
        return clients.openWindow(target);
      })(),
    ]),
  );
});
