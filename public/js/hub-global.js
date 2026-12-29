(() => {
  'use strict';
  const $ = (s) => document.querySelector(s),
    esc = (x) =>
      String(x ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;' })[c],
      ),
    locales = window.CafeLocales;
  let lang = 'en';
  const index = Object.keys(locales),
    words = new Map(window.CafeWords.map((a) => [a[0].toLowerCase(), a]));
  const t = (s) => words.get(s.toLowerCase())?.[index.indexOf(lang)] || s;
  async function api(path, body, base = '/api/hub', key) {
    const r = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-IA-Hub': '1',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!d.success) throw Error(t(d.message || d.msg || 'Service unavailable.'));
    return d;
  }
  function translate(root) {
    if (lang === 'en') return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    if (root.nodeType === 3) nodes.push(root);
    while (walk.nextNode()) nodes.push(walk.currentNode);
    for (const n of nodes) {
      if (
        !n.parentElement ||
        n.parentElement.closest(
          'script,style,code,pre,samp,[data-reference],input,textarea,kbd,bdi,[translate=no],.notranslate,[data-id-value],option:not([value]),option[value=""],option[data-id],[contenteditable]',
        )
      )
        continue;
      const s = n.textContent.trim();
      if (s && s !== t(s)) n.textContent = n.textContent.replace(s, t(s));
    }
  }
  function dialog(title, html) {
    $('#iaDialog')?.remove();
    const d = document.createElement('dialog');
    d.className = 'hc';
    d.id = 'iaDialog';
    d.innerHTML = `<div class="hrow"><h2>${esc(title)}</h2><button data-close type="button">Close</button></div>${html}<div role="alert" class="herror"></div>`;
    document.body.append(d);
    d.querySelector('[data-close]').onclick = () => d.close();
    d.onclose = () => d.remove();
    d.showModal();
    return d;
  }
  function access(c, where, purpose) {
    const providers = ['phone', 'google', 'apple'].filter(
      (k) => c.features.includes(k) || c.linked.includes(k),
    );
    where.innerHTML = providers
      .map(
        (k) =>
          `<button type="button" data-provider="${k}" ${!c.ready[k] && !c.linked.includes(k) ? 'disabled' : ''}>${k === 'phone' ? 'Phone OTP' : k === 'apple' ? 'Sign in with Apple' : 'Google'}${c.linked.includes(k) ? ' · Disconnect' : !c.ready[k] ? ' · not configured' : ''}</button>`,
      )
      .join('');
    for (const btn of where.querySelectorAll('button'))
      btn.onclick = () => {
        const provider = btn.dataset.provider;
        const linked = c.linked.includes(provider);
        const d = dialog(
          linked ? 'Disconnect' : btn.textContent,
          `<form><p>${provider === 'phone' ? 'For Nigerian numbers including Glo. This verifies access to the number, not the carrier.' : 'You will continue on the provider’s secure site.'}</p>${provider === 'phone' && !linked ? '<label>Phone number<input type="tel" name="phone" required></label>' : ''}${purpose === 'link' ? '<label>Password<input name="password" type="password" required autocomplete="current-password"></label>' : ''}<button class="hprimary">${linked ? 'Disconnect' : 'Continue'}</button></form>`,
        );
        const f = d.querySelector('form');
        let challenge, phone;
        f.onsubmit = async (e) => {
          e.preventDefault();
          const data = Object.fromEntries(new FormData(f));
          const submit = f.querySelector('button');
          submit.disabled = true;
          try {
            const r = challenge
              ? await api('/auth/verify', { challenge, phone, code: data.code })
              : await api(linked ? '/auth/disconnect' : '/auth/start', { ...data, provider, purpose });
            if (r.challenge) {
              phone = data.phone;
              challenge = r.challenge;
              f.innerHTML =
                '<label>Enter the SMS verification code<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label><button class="hprimary">Verify</button>';
            } else location.assign(r.redirect || '/access');
          } catch (err) {
            d.querySelector('.herror').textContent = err.message;
            submit.disabled = false;
          }
        };
      };
  }
  function message(m) {
    const d = dialog(
      m.title,
      `${m.image ? `<img src="${esc(m.image)}" alt="">` : ''}<p translate="no">${esc(m.body)}</p>${m.url ? `<a target="_blank" rel="noopener noreferrer" href="${esc(m.url)}">${esc(m.action || 'View')}</a>` : ''}<button class="hprimary" id="ackHub">${m.frequency === 'acknowledge' ? 'Acknowledge' : 'Dismiss'}</button>`,
    );
    const ack = async () => {
      try {
        await api('/message/' + m.id, { ack: m.frequency !== 'daily' });
        d.close();
      } catch (e) {
        d.querySelector('.herror').textContent = e.message;
      }
    };
    if (m.frequency === 'acknowledge') {
      d.querySelector('[data-close]').hidden = true;
      d.oncancel = (e) => e.preventDefault();
    } else {
      d.querySelector('[data-close]').onclick = ack;
      d.oncancel = (e) => {
        e.preventDefault();
        ack();
      };
    }
    $('#ackHub').onclick = ack;
    api('/message/' + m.id, { ack: false }).catch(() => {});
  }
  const path = location.pathname;
  const ready = api('/context').then((c) => {
    let saved;
    try {
      saved = localStorage.getItem('cafe.locale');
    } catch {}
    lang = [c.lang, saved, navigator.language.split('-')[0], 'en'].find((s) => c.languages.includes(s));
    const html = document.documentElement;
    html.lang = lang;
    html.dir = lang === 'ar' ? 'rtl' : 'ltr';
    const host =
      $('[data-lang]') ||
      $('#baydrawer nav') ||
      $('#baydrawer') ||
      $('header.frontbar>div') ||
      $('.workbar') ||
      $('footer') ||
      $('main') ||
      document.body;
    const selector = document.createElement('select');
    selector.className = 'hcLang';
    selector.setAttribute('aria-label', t('Language'));
    selector.setAttribute('translate', 'no');
    selector.innerHTML = c.languages
      .map((k) => `<option value="${esc(k)}" ${k === lang ? 'selected' : ''}>${esc(locales[k])}</option>`)
      .join('');
    selector.onchange = async () => {
      try {
        if (c.signed) await api('/language', { lang: selector.value });
        try {
          localStorage.setItem('cafe.locale', selector.value);
        } catch {}
        location.reload();
      } catch (e) {
        dialog('Language', esc(e.message));
      }
    };
    host.append(selector);
    if ($('#accountForm') && ['/login', '/register', '/forgot'].includes(path)) {
      const el = document.createElement('div');
      el.className = 'hc authMethods';
      $('#accountForm').after(el);
      if (path === '/register' && c.verified) {
        el.textContent = 'Verified. Complete your account details below.';
        for (const k of ['phone', 'email'])
          if (c.verified[k]) {
            const input = $('#accountForm').elements[k];
            input.value = c.verified[k];
            input.readOnly = true;
          }
      } else if (path === '/forgot')
        access({ ...c, features: c.features.filter((f) => f === 'phone') }, el, 'recover');
      else access(c, el, path.slice(1));
    }
    const nav = $('#baydrawer nav') || $('#baydrawer');
    if (nav) {
      const a = document.createElement('a');
      a.href = '/bulk';
      a.textContent = 'Bulk transactions';
      nav.prepend(a);
    }
    if (
      !path.startsWith('/admin') &&
      ($('footer') ||
        ['/dashboard', '/profile', '/developer', '/support', '/'].includes(path) ||
        path.startsWith('/docs/'))
    ) {
      const foot = document.createElement('div');
      foot.className = 'hc hcLinks';
      foot.innerHTML = `${c.features.includes('community') ? '<a href="/community">Community</a>' : ''} ${c.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join('')} <a href="/docs/automation">Bulk API</a>`;
      ($('footer') || $('main') || document.body).append(foot);
    }
    const popup = c.inbox.find(
      (m) =>
        !m.ack &&
        m.frequency !== 'inbox' &&
        (!m.seen ||
          m.frequency === 'acknowledge' ||
          (m.frequency === 'daily' && Date.now() - Date.parse(m.seen) > 86400000)),
    );
    if (popup && !path.startsWith('/admin') && !$('dialog[open]')) message(popup);
    if (lang !== 'en') {
      translate(document.body);
      new MutationObserver((rs) => {
        for (const r of rs) {
          if (r.type === 'characterData') translate(r.target);
          else r.addedNodes.forEach((n) => translate(n));
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }
    return c;
  });
  ready.catch(() => {});
  window.Hub = {
    ready,
    api,
    dialog,
    access,
    message,
    esc,
    t,
    number: (v) => new Intl.NumberFormat(lang).format(v),
    money: (k) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'NGN' }).format(k / 100),
    date: (s, tz = 'Africa/Lagos') =>
      s
        ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(
            new Date(s),
          )
        : '—',
  };
})();
