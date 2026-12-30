/* Shared DOM components. No HTML from request data. */
(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let mode = 'system';
  try {
    const saved = localStorage.getItem('ia-appearance');
    if (['dark', 'light'].includes(saved)) mode = saved;
  } catch {}
  function applyTheme() {
    const resolved = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.appearance = mode;
    for (const b of document.querySelectorAll('[data-ia-theme]')) {
      b.textContent = mode === 'system' ? 'Auto' : mode === 'light' ? 'Light' : 'Dark';
      b.title = 'Appearance: ' + mode + '. Change theme';
      b.setAttribute('aria-label', b.title);
    }
  }
  function themeButton(b) {
    if (!b || b.hasAttribute('data-ia-theme')) return;
    b.dataset.iaTheme = '';
    b.onclick = () => {
      mode = mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system';
      try {
        localStorage.setItem('ia-appearance', mode);
      } catch {}
      applyTheme();
    };
    applyTheme();
  }
  applyTheme();
  media.addEventListener?.('change', applyTheme);
  window.addEventListener('storage', (e) => {
    if (e.key === 'ia-appearance') {
      mode = ['light', 'dark'].includes(e.newValue) ? e.newValue : 'system';
      applyTheme();
    }
  });
  document.addEventListener('DOMContentLoaded', () => {
    if (document.documentElement.classList.contains('workspace')) return;
    const box = document.querySelector('#baydrawer') || document.querySelector('.frontbar>div');
    if (box) {
      const b = make('button', 'ia-theme');
      b.type = 'button';
      box.append(b);
      themeButton(b);
    }
  });
  const make = (tag, cls = '', text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const btn = (label, click, kind = '') => {
    const b = make('button', 'a-btn ' + kind, label);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  };
  const link = (label, url, cls = 'a-link') => {
    const a = make('a', cls, label);
    a.href = url;
    return a;
  };
  const group = (cls, ...items) => {
    const e = make('div', cls);
    e.append(...items);
    return e;
  };
  const money = (n) =>
    n == null || n === '' || !Number.isFinite(Number(n))
      ? '—'
      : Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
  function summary(rows) {
    const list = make('div', 'a-summary');
    for (const [label, value, total] of rows) {
      if (value == null || value === '') continue;
      list.append(
        group('a-line' + (total ? ' a-total' : ''), make('span', '', label), make('strong', '', value)),
      );
    }
    return list;
  }
  function note(text, tone = 'info') {
    const el = make('div', 'a-alert', text);
    el.dataset.tone = tone;
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    return el;
  }
  let timer;
  function toast(text, tone = 'info') {
    clearTimeout(timer);
    document.querySelector('#atlasToast')?.remove();
    const t = note(text, tone);
    t.id = 'atlasToast';
    t.classList.add('a-toast');
    (Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body).append(t);
    timer = setTimeout(() => t.remove(), 3500);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const target = document.activeElement;
      const a = make('textarea', 'a-input');
      a.value = text;
      a.readOnly = true;
      (target?.closest('dialog') || document.body).append(a);
      a.select();
      a.setSelectionRange(0, a.value.length);
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      a.remove();
      target?.focus();
      if (!ok) {
        toast('Select the text and use Copy on your device.', 'warning');
        return false;
      }
    }
    toast('Copied to clipboard', 'success');
    return true;
  }
  let seq = 0;
  function dialog({
    title,
    description,
    content,
    action,
    cancel = 'Cancel',
    danger = false,
    submit,
    onClose,
  }) {
    const d = make('dialog', 'a-dialog'),
      heading = make('h2', '', title),
      body = make('div', 'a-stack'),
      foot = make('div', 'a-actions');
    heading.id = 'atlasTitle' + ++seq;
    d.setAttribute('aria-labelledby', heading.id);
    const close = () => {
      if (!busy && d.open) d.close();
    };
    let busy = false;
    const x = btn('×', close);
    x.className = 'a-icon';
    x.setAttribute('aria-label', 'Close dialog');
    const err = note('', 'error');
    if (description) body.append(make('p', 'a-muted', description));
    if (content) body.append(content);
    body.append(err);
    d.append(group('a-row', heading, x), body, foot);
    const cancelBtn = btn(cancel, close, 'line');
    foot.append(cancelBtn);
    const api = {
      el: d,
      body,
      foot,
      heading,
      close,
      error: (text) => {
        err.textContent = text;
        err.scrollIntoView({ block: 'nearest' });
      },
      async run(job, button) {
        if (busy) return;
        busy = true;
        err.textContent = '';
        d.setAttribute('aria-busy', 'true');
        const buttons = [...d.querySelectorAll('button:enabled')];
        buttons.forEach((b) => (b.disabled = true));
        button?.setAttribute('aria-busy', 'true');
        try {
          await job(api);
        } catch {
          api.error('Unable to confirm this request. Check history before trying again.');
        } finally {
          busy = false;
          d.removeAttribute('aria-busy');
          for (const b of buttons) b.disabled = false;
          button?.removeAttribute('aria-busy');
        }
      },
    };
    if (action) {
      const ok = btn(
        action,
        () => {
          for (const f of body.querySelectorAll('input,select,textarea')) if (!f.reportValidity()) return;
          api.run(submit, ok);
        },
        danger ? 'danger' : '',
      );
      foot.append(ok);
    }
    d.addEventListener('cancel', (e) => {
      if (busy) e.preventDefault();
    });
    d.onclose = () => {
      d.querySelectorAll('input').forEach((i) => (i.value = ''));
      d.replaceChildren();
      d.remove();
      onClose?.();
    };
    document.body.append(d);
    d.showModal();
    (body.querySelector('input:not(:disabled)') || cancelBtn).focus({ preventScroll: true });
    return api;
  }
  const confirm = (message, title = 'Review action') =>
    new Promise((resolve) =>
      dialog({
        title,
        description: message,
        action: 'Confirm',
        danger: /delete|revoke|cancel this|remove/i.test(message),
        submit: ({ el }) => {
          resolve(true);
          el.close();
        },
        onClose: () => resolve(false),
      }),
    );
  const result = (title, text, tone = 'info') =>
    dialog({
      title,
      content: group('a-stack', note(text, tone), link('View transaction history →', '/transactions')),
      cancel: 'Close',
    });
  function review(modal, network, name, phone, total) {
    modal.querySelector('.a-summary')?.remove();
    const h = modal.querySelector('#pinTitle');
    if (h) {
      h.textContent = 'Review & pay';
      h.after(
        summary([
          ['Bundle', network + ' · ' + name],
          ['Recipient', phone],
          ['Total debit', money(total), true],
        ]),
      );
    }
  }
  // Commit once per page; never retry a financial request from the browser.
  let submitting = false;
  async function checkout(path, opts) {
    if (submitting)
      return new Response(
        JSON.stringify({ status: 'pending', success: false, msg: 'A payment is already being checked.' }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      );
    submitting = true;
    const root = document.documentElement;
    root.dataset.checkout = 'busy';
    const banner = make('div', 'ia-progress', 'Confirming payment…');
    banner.setAttribute('role', 'status');
    document.body.append(banner);
    const ctrl = new AbortController(),
      timer = setTimeout(() => ctrl.abort(), 85000);
    try {
      const r = await fetch(path, {
        ...opts,
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        signal: ctrl.signal,
      });
      const body = await r.text();
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Missing result');
      return new Response(body, { status: r.status, headers: { 'Content-Type': 'application/json' } });
    } catch {
      return new Response(
        JSON.stringify({
          success: false,
          status: 'pending',
          code: 'pending',
          message: 'Confirmation unavailable. Check history before retrying.',
          msg: 'Confirmation unavailable. Check history before retrying.',
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      );
    } finally {
      clearTimeout(timer);
      submitting = false;
      delete root.dataset.checkout;
      banner.remove();
    }
  }
  function payment(response, data) {
    const raw = data?.status || data?.trx?.status || data?.data?.status || data?.code;
    const state = IAState.tone(raw);
    const id =
      data?.request_id ||
      data?.data?.request_id ||
      data?.trx?.request_id ||
      data?.reference ||
      data?.requestId;
    const pointer = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? ' Reference: ' + id : '';
    if (response?.status === 503 && data?.error?.code === 'service_unavailable') {
      result('Service paused', 'No charge was made.', 'warning');
      return 'unavailable';
    }
    if ([400, 422, 200].includes(response?.status) && state === 'refunded') {
      result('Wallet credited', 'Delivery was not completed. Your payment was returned.', 'warning');
      return 'refunded';
    }
    if (
      !response ||
      response.status === 202 ||
      response.status >= 500 ||
      data?.code === 'duplicate_request_id' ||
      (response.status === 409 && id) ||
      (response.ok && state === 'pending') ||
      ['processing', 'pending', 'duplicate'].includes(String(raw).toLowerCase())
    ) {
      result(
        'Check your payment',
        'Delivery has not been confirmed. Do not pay again. Check transaction history.' + pointer,
        'warning',
      );
      return 'pending';
    }
    if (response.ok && data.success === true && state === 'success') {
      result('Purchase confirmed', 'Delivery confirmed.' + pointer, 'success');
      return 'success';
    }
    if (response.ok && state !== 'failed' && data.success !== false) {
      result('Check your payment', 'No final status yet. Check History before paying again.', 'warning');
      return 'pending';
    }
    result(
      'Purchase not completed',
      data?.msg || data?.message || 'Check the details and your payment history.',
      'error',
    );
    return 'failed';
  }
  function prompt(label, value = '') {
    return new Promise((resolve) => {
      const field = make('label', 'a-field', label),
        input = make('input');
      input.required = true;
      input.value = value || '';
      input.maxLength = 300;
      if (/reason|verification/i.test(label)) input.minLength = 6;
      field.append(input);
      dialog({
        title: 'Review change',
        content: field,
        action: 'Continue',
        submit: ({ el }) => {
          resolve(input.value.trim());
          el.close();
        },
        onClose: () => resolve(null),
      });
    });
  }
  window.Atlas = {
    prompt,
    checkout,
    themeButton,
    review,
    payment,
    make,
    group,
    btn,
    link,
    summary,
    money,
    note,
    toast,
    copy,
    dialog,
    confirm,
    result,
  };
  // Adapt existing route-specific controls without changing their event contracts.
  document.addEventListener('DOMContentLoaded', () => {
    const main = document.querySelector('main,.desk,.baymain,[role=main]');
    if (main) {
      main.id ||= 'mainContent';
      main.tabIndex = -1;
      document.body.prepend(link('Skip to content', '#' + main.id, 'skip-content'));
    }
    const overlays =
      '.modal-overlay,.processing-overlay,.overlay[aria-hidden],.modal-mask,.modal-backdrop-custom,.modalMask,.bank-modal-overlay,.workspace #reasonModal,.workspace #modal';
    let previous = new WeakMap();
    const visible = new Set();
    function sync(el) {
      if (!el.matches(overlays)) return;
      const on = el.matches('.modalMask')
        ? el.classList.contains('show')
        : (el.getAttribute('aria-hidden') !== 'true' &&
            el.getClientRects().length &&
            getComputedStyle(el).visibility !== 'hidden' &&
            getComputedStyle(el).opacity !== '0') ||
          (el.matches('.show,.open,.active,[aria-hidden="false"]') && el.getClientRects().length);
      if (on && !visible.has(el)) {
        visible.add(el);
        previous.set(el, document.activeElement);
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute(
          'aria-label',
          el.querySelector('h2,h3,h4,h5,.modal-title,.modalHead b')?.textContent.trim() || 'Please wait',
        );
        el.tabIndex = -1;
        queueMicrotask(() => {
          if (!el.contains(document.activeElement))
            (el.querySelector('input:not([disabled],[type=hidden])') || el).focus({ preventScroll: true });
        });
      } else if (!on && visible.delete(el)) {
        el.removeAttribute('aria-modal');
        previous.get(el)?.focus({ preventScroll: true });
      }
    }
    document.addEventListener(
      'keydown',
      (e) => {
        const el = [...visible].at(-1);
        if (!el || document.querySelector('dialog[open],.modal.show')) return;
        if (e.key === 'Escape') {
          const b = el.querySelector(
            '[id^=cancel],.modal-close,[data-dismiss],.modal-btn.secondary,[data-close],#modalCancel',
          );
          if (b && !b.disabled) {
            e.stopImmediatePropagation();
            b.click();
          }
        }
        if (e.key !== 'Tab') return;
        const items = [
          ...el.querySelectorAll(
            'input:enabled,button:enabled,a[href],select:enabled,textarea:enabled,[tabindex="0"]',
          ),
        ].filter((x) => x.getClientRects().length);
        const first = items[0] || el,
          last = items.at(-1) || el;
        if (
          !items.includes(document.activeElement) ||
          (e.shiftKey && document.activeElement === first) ||
          (!e.shiftKey && document.activeElement === last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      },
      true,
    );
    const prepare = (root) => {
      for (const el of root.querySelectorAll('input:not([type=hidden]),select,textarea,button')) {
        if (
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby') ||
          el.labels?.length ||
          (el.matches('button') && el.textContent.trim())
        )
          continue;
        const label =
          el.title ||
          el.placeholder ||
          el.name ||
          el.id ||
          el.querySelector('i')?.className ||
          el.querySelector('svg')?.getAttribute('class');
        if (label)
          el.setAttribute(
            'aria-label',
            label
              .replace(/([a-z])([A-Z])/g, '$1 $2')
              .replace(/\b(bi|lucide|btn)\b|[-_]/gi, ' ')
              .trim(),
          );
      }
      for (const el of root.querySelectorAll('.toast-notification,.toast,[id$=Status],.modal-error'))
        if (!el.hasAttribute('role'))
          el.setAttribute('role', el.matches('.modal-error') ? 'alert' : 'status');
      for (const el of root.querySelectorAll(
        '.tab-bar .tab,.notif-bell,.net-card,.disco-card,.meter-card,.denom-card,.network-card,.net-option,.type-chip',
      ))
        if (!el.matches('button,a,input,[tabindex]')) {
          el.tabIndex = 0;
          el.setAttribute('role', 'button');
          el.addEventListener('keydown', (e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              el.click();
            }
          });
        }
      for (const el of root.querySelectorAll('a[href]'))
        if (el.pathname === location.pathname && !el.hash && el.closest('nav,.sidebar,.frontbar'))
          el.setAttribute('aria-current', 'page');
    };
    prepare(document);
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') {
          sync(r.target);
          continue;
        }
        for (const el of r.addedNodes) if (el.nodeType === 1 && el.childElementCount) prepare(el);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-hidden', 'style'],
    });
  });
})();

// Shared destinations for surfaces outside the signed-in customer shell.
// Staff tools use the shared workNav shell instead.
document.addEventListener('DOMContentLoaded', () => {
  if (document.querySelector('ia-navigation') || document.documentElement.classList.contains('workspace'))
    return;
  if(document.body.classList.contains('hubShell'))return;
  const root = document.documentElement.classList;
  const docs = root.contains('ui-docs') || document.body.classList.contains('guide');
  const { make, link } = Atlas;
  const dock = make('nav', 'ia-dock');
  dock.setAttribute('aria-label', 'Quick navigation');
  const publicLinks = [
    ['Home', '/', 'house'],
    ['Prices', '/pricing', 'tags'],
    ['About', '/about', 'info-circle'],
    ['API', '/developer', 'code-slash'],
    ['Sign in', '/login', 'person-circle'],
  ];
  const audience = docs
    ? [
        ['Guide', '/developer', 'book'],
        ['Wallet', '/docs/wallet', 'wallet2'],
        ['Orders', '/docs/orders', 'receipt'],
        ['Keys', '/profile#developer', 'key'],
        ['Support', '/support', 'headset'],
      ]
    : publicLinks;
  function button(text, fn) {
    const b = make('button', '', text);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }
  function shortcut([title, href, icon]) {
    const a = typeof href === 'string' ? link(title, href, '') : button(title, href);
    const i = make('i', 'bi bi-' + icon);
    i.setAttribute('aria-hidden', 'true');
    a.prepend(i);
    if (a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
    return a;
  }
  const opener = button('☰', openMenu);
  opener.className = 'ia-open';
  opener.setAttribute('aria-label', 'Open navigation menu');
  opener.setAttribute('aria-expanded', 'false');
  opener.setAttribute('aria-haspopup', 'dialog');
  const bar = make('div', 'ia-bar');
  bar.append(opener, link('IA Café', '/', 'ia-wordmark'), make('small', '', docs ? 'Developer guide' : ''));
  const front = document.querySelector('.frontbar > div');
  if (front) {
    front.querySelector('details')?.remove();
    front.prepend(opener);
  } else {
    if (document.body.matches('.guide,.access')) document.querySelector('body > header')?.remove();
    const appearance = make('button', 'ia-theme');
    appearance.type = 'button';
    bar.append(appearance);
    Atlas.themeButton(appearance);
    document.body.prepend(bar);
  }
  function openMenu() {
    const d = make('dialog', 'ia-sheet');
    d.setAttribute('aria-label', 'Navigation menu');
    const close = button('×', () => d.close());
    close.className = 'ia-open';
    close.setAttribute('aria-label', 'Close menu');
    const head = make('div', 'ia-bar');
    head.append(make('strong', '', 'IA Café'), close);
    const list = make('nav', 'ia-index');
    {
      if (docs)
        for (const [label, dest] of [
          ['Developer guide', '/developer'],
          ['Quick start', '/docs/getting-started'],
          ['Wallet', '/docs/wallet'],
          ['Airtime', '/docs/airtime'],
          ['Budget Data', '/docs/budget-data'],['Cable TV','/docs/cable'],
          ['Electricity', '/docs/electricity'],
          ['Recharge PINs', '/docs/epins'],
          ['Social', '/docs/smm'],
          ['Airtime to cash', '/docs/a2c'],
          ['Verify customer', '/docs/verify'],
          ['Orders', '/docs/orders'],
          ['Webhooks', '/docs/webhooks'],
          ['API keys', '/profile#developer'],
        ])
          list.append(link(label, dest, ''));
      for (const [label, dest] of [
        ['Home', '/'],
        ['All services', '/#services'],
        ['Pricing', '/pricing'],
        ['Join giveaway', '/giveaways'],
        ['Host giveaway', '/giveaways?tab=host'],
        ['QR generator', '/qr'],
        ['About us', '/about'],
        ['Developer API', '/developer'],
        ['Common questions', '/#faq'],
        ['Contact', '/about#contact'],
        ['Terms & privacy', '/terms'],
        ['Sign in', '/login'],
        ['Create account', '/register'],
        ['Dashboard', '/dashboard'],
      ])
        if (!list.querySelector(`a[href="${dest}"]`)) list.append(link(label, dest, ''));
    }
    for (const a of list.querySelectorAll('a')) {
      if (a.pathname === location.pathname && !a.hash) a.setAttribute('aria-current', 'page');
      a.addEventListener('click', () => d.close());
    }
    if(front){const theme=make('button','ia-theme');theme.type='button';Atlas.themeButton(theme);list.prepend(theme);}
    list.prepend(head);
    d.append(list);
    document.body.append(d);
    opener.setAttribute('aria-expanded', 'true');
    d.onclose = () => {
      opener.setAttribute('aria-expanded', 'false');
      d.remove();
      opener.focus({ preventScroll: true });
    };
    d.onclick = (e) => {
      if (e.target === d) d.close();
    };
    d.showModal();
    close.focus();
  }
  dock.replaceChildren(...audience.map(shortcut));
  document.body.append(dock);
  document.body.classList.add('has-ia-dock');
});

;document.addEventListener('DOMContentLoaded',()=>{
 if(!document.querySelector('ia-navigation')&&!['/','/terms','/landing','/about','/dashboard','/terms.html'].includes(location.pathname))return;
 fetch('/api/support/address',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(x=>{
 if(!x?.brand)return;
 document.title=document.title.replace(/IA Caf[eé]/i,()=>x.brand);
 document.querySelectorAll('ia-navigation a,.cafe-logo').forEach(a=>{for(const t of a.childNodes)if(t.nodeType===3&&/^IA CAFÉ$/i.test(t.textContent.trim()))t.textContent=x.brand});
 const main=document.querySelector('main');if(!main)return;
 const notice=/^\/terms/.test(location.pathname)?x.terms:x.notice;if(!notice)return;
 const bar=document.createElement('aside');bar.className='owner-notice';const strong=document.createElement('strong');strong.textContent=x.brand;bar.append(strong,document.createTextNode(notice));main.prepend(bar)
 }).catch(()=>{});
});
