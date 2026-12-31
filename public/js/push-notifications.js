(() => {
  'use strict';
  if (window.IAPush) return;
  const root = document.querySelector('#iaPush'),
    mode = root?.dataset.mode,
    ios =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone,
    platform = standalone
      ? 'PWA'
      : ios
        ? 'iOS'
        : /Android/i.test(navigator.userAgent)
          ? 'Android'
          : 'Desktop';
  const store = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem('ia-push2-' + k);
      localStorage.setItem('ia-push2-' + k, v);
    } catch {}
  };
  const pending = (v) => {
    try {
      if (v === undefined) return Number(sessionStorage.getItem('ia-push2-allow')) > Date.now();
      sessionStorage.setItem('ia-push2-allow', v ? Date.now() + 600000 : 0);
    } catch {}
  };
  const supported =
    window.isSecureContext &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;
  const blocked = ios
    ? 'Notifications are blocked. Open Settings → Notifications → IA Café and allow alerts.'
    : 'Notifications are blocked. In Chrome, tap the site controls beside the address → Permissions → Notifications → Allow. Also check your phone’s notification settings, then return here.';
  const unsupported =
    ios && !standalone
      ? 'Open this site in Safari, tap Share → Add to Home Screen and launch IA Café from its icon (iOS 16.4+).'
      : 'Use a supported browser over HTTPS, outside private browsing or an in-app browser.';
  function timed(task, ms = 15000) {
    let timer;
    return Promise.race([
      task,
      new Promise(
        (_, no) =>
          (timer = setTimeout(
            () => no(Error('Connection timed out. Check your connection and try again.')),
            ms,
          )),
      ),
    ]).finally(() => clearTimeout(timer));
  }
  async function api(path, body) {
    const r = await timed(
      fetch('/api/' + path, {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-IA-Push': '2' },
        body: body ? JSON.stringify(body) : undefined,
      }),
      21000,
    );
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.success)
      throw Object.assign(Error(d?.msg || 'Could not verify push settings. Sign in and retry.'), {
        http: r.status,
      });
    return d;
  }
  function permit() {
    if (!supported) return Promise.reject(Error(unsupported));
    if (Notification.permission === 'denied') return Promise.reject(Error(blocked));
    if (Notification.permission === 'granted') return Promise.resolve(true);
    return Notification.requestPermission().then((v) => {
      if (v !== 'granted')
        throw Error(
          v === 'denied' ? blocked : 'You dismissed the prompt. Try Enable notifications again.',
        );
      return true;
    });
  }
  let registration;
  async function worker() {
    if (!supported) throw Error(unsupported);
    if (!registration)
      registration = timed(
        navigator.serviceWorker
          .register('/service-worker.js', { scope: '/', updateViaCache: 'none' })
          .then(() => navigator.serviceWorker.ready),
      ).catch((e) => {
        registration = null;
        throw e;
      });
    return registration;
  }
  async function connect(replace = true) {
    const [r, { publicKey }] = await Promise.all([worker(), api('vapid-public-key')]);
    const s = publicKey.replace(/-/g, '+').replace(/_/g, '/'),
      key = Uint8Array.from(atob(s + '='.repeat((4 - (s.length % 4)) % 4)), (x) => x.charCodeAt(0));
    let sub = await r.pushManager.getSubscription();
    const old = sub?.options?.applicationServerKey;
    if (old && new Uint8Array(old).join() !== key.join()) {
      if (!replace) throw Error('Signing key changed. Re-enable in your customer profile first.');
      await sub.unsubscribe();
      sub = null;
    }
    return (
      sub ||
      (await timed(r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }), 25000))
    );
  }
  window.IAPush = { permit, connect, api, worker };
  if (document.body.dataset.pushAdmin) return;
  function node(t, cl, txt) {
    const x = document.createElement(t);
    x.className = cl;
    if (txt) x.textContent = txt;
    return x;
  }
  function button(label, fn, soft = false) {
    const b = node('button', 'iaBtn' + (soft ? ' iaSoft' : ''), label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }
  function promptCard(login, done) {
    if (!window.HTMLDialogElement || document.getElementById('iaPrompt')) return done(false);
    const d = node('dialog', '');
    d.id = 'iaPrompt';
    d.setAttribute('aria-label', 'Allow IA Café notifications');
    const img = node('img', '');
    img.src = '/icons/icon-192x192.png';
    img.alt = '';
    const close = (ok) => {
      if (!d.open) return;
      d.close();
      d.remove();
      store('asked', '1');
      done(ok);
    };
    d.append(
      img,
      node('span', 'iaTag', 'IA CAFÉ   /   DEVICE ALERTS'),
      node('b', 'iaTitle', 'Stay in the loop'),
      node(
        'p',
        'iaCopy',
        'Get inbox reminders and offers on this device, even when IA Café is closed. You can turn them off in Profile. Only enable on a device you trust.',
      ),
      button(login ? 'Enable alerts & sign in' : 'Enable notifications', async () => {
        if (!d.open) return;
        try {
          await permit();
          pending(true);
          close(true);
        } catch {
          close(false);
        }
      }),
      button(login ? 'Sign in without alerts' : 'Not now', () => close(false), true),
    );
    d.oncancel = (e) => {
      e.preventDefault();
      close(false);
    };
    document.body.append(d);
    try {
      d.showModal();
    } catch {
      d.remove();
      done(false);
    }
  }
  if (mode === 'login') {
    const f = document.getElementById('accountForm');
    if (
      !supported ||
      !f ||
      store('asked') ||
      Notification.permission === 'denied' ||
      !window.HTMLDialogElement ||
      !HTMLFormElement.prototype.requestSubmit ||
      !HTMLDialogElement.prototype.showModal
    )
      return;
    let pass = false;
    f.addEventListener(
      'submit',
      (e) => {
        if (pass) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        promptCard(true, () => {
          pass = true;
          f.requestSubmit();
        });
      },
      true,
    );
    return;
  }
  if (!root && !pending()) return;
  let sub,
    working = false,
    linked = false;
  function paint(title, text, buttons = []) {
    if (!root) return;
    root.hidden = false;
    root.setAttribute('aria-live', 'polite');
    root.replaceChildren(
      node('span', 'iaTag', 'DEVICE NOTIFICATIONS'),
      node('b', 'iaTitle', title),
      node('span', 'iaCopy', text),
      ...buttons,
    );
  }
  function show(msg) {
    if (linked)
      paint(
        'Notifications enabled',
        msg || 'This device is linked to your account. Try a test to check delivery.',
        [button('Send test', () => run(test)), button('Disable', () => run(disable), true)],
      );
    else
      paint('Notifications off', msg || 'Receive inbox reminders and offers on this device.', [
        button('Enable notifications', () => run(enable)),
      ]);
  }
  async function run(fn) {
    if (working) return;
    working = true;
    try {
      await fn();
    } catch (e) {
      show(e.name === 'NotAllowedError' ? blocked : e.message || 'Push setup failed. Try again.');
    } finally {
      working = false;
    }
  }
  async function save(explicit) {
    paint('Connecting…', 'Registering this device with IA Café.');
    sub = await connect();
    const result = await api('subscribe', { subscription: sub, platform, explicit });
    linked = result.linked;
    pending(false);
    store('asked', '1');
    store('off', '0');
    show();
  }
  async function enable() {
    await permit();
    await save(true);
  }
  async function test() {
    paint('Checking delivery…', 'Sending a test to this device only.');
    let result;
    try {
      result = await api('push/test', { subscription: sub });
    } catch (e) {
      if (e.http === 410) {
        linked = false;
        try {
          await sub.unsubscribe();
        } catch {}
        sub = null;
      }
      throw e;
    }
    paint('Test submitted', 'Push service accepted the test. Waiting for this device…');
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (!linked) return;
      const ack = await api('push/test/' + result.id);
      if (ack.shown) {
        show(
          'Test displayed on this device. If you did not see it, check system notifications and Do Not Disturb.',
        );
        return;
      }
    }
    show('Push service accepted the test. Display not confirmed yet. Check your phone settings.');
  }
  async function disable() {
    paint('Turning off…', 'Removing this device.');
    await api('unsubscribe', { subscription: sub });
    linked = false;
    store('off', '1');
    pending(false);
    try {
      await sub.unsubscribe();
    } catch {}
    sub = null;
    show('This device has been removed. Browser permission may still say Allow.');
  }
  async function inspect() {
    if (!supported) {
      paint('Device setup', unsupported);
      return;
    }
    if (Notification.permission === 'denied') {
      linked = false;
      paint('Notifications blocked', blocked, [button('Check again', () => run(inspect))]);
      return;
    }
    if (Notification.permission !== 'granted') {
      linked = false;
      show();
      if (mode === 'dashboard' && !store('asked'))
        promptCard(false, (ok) => {
          if (ok) run(() => save(true));
          else
            show(
              Notification.permission === 'denied'
                ? blocked
                : 'You can enable notifications here at any time.',
            );
        });
      return;
    }
    if (pending()) {
      try {
        await save(true);
      } catch (e) {
        pending(false);
        if (
          mode === 'dashboard' &&
          document.getElementById('notifBtn')?.getAttribute('aria-expanded') === 'false'
        )
          document.getElementById('notifBtn').click();
        throw e;
      }
      return;
    }
    const r = await worker();
    sub = await r.pushManager.getSubscription();
    if (!sub) {
      linked = false;
      show();
      offerSetup();
      return;
    }
    const status = await api('push/device', { subscription: sub });
    linked = status.linked;
    if (status.other) {
      show('This device is linked to another account. Enable to move it to this account.');
      return;
    }
    if (linked) {
      try {
        return await save(false);
      } catch (e) {
        linked = false;
        throw e;
      }
    }
    show('Browser permission is on. Tap Enable notifications to link this account.');
    offerSetup();
  }
  function offerSetup() {
    if (mode === 'dashboard' && !store('asked'))
      promptCard(false, (ok) => {
        if (ok) run(() => save(true));
      });
  }
  if (mode === 'profile' && location.hash === '#push') {
    root.closest('details').open = true;
    window.addEventListener('load', () => root.scrollIntoView({ block: 'center' }));
  }
  if (supported) worker().catch(() => {});
  run(inspect);
  if (root)
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) run(inspect);
    });
})();
