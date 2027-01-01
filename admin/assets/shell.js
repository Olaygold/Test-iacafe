'use strict';
const Studio = (() => {
  const page = document.body.dataset.page,
    $ = (s) => document.getElementById(s),
    all = (s, base = document) => [...base.querySelectorAll(s)],
    root = $('workspace'),
    esc = (v) =>
      String(v ?? '').replace(
        /[&<>"']/g,
        (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
      ),
    i = (k, size = 18) =>
      `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${vectors[k] || ''}</svg>`,
    num = (v) => (v == null ? '—' : Number(v).toLocaleString('en-NG', { maximumFractionDigits: 2 })),
    money = (v) =>
      v == null || v === ''
        ? '—'
        : '₦' +
          Number(v).toLocaleString('en-NG', {
            minimumFractionDigits: Number(v) % 1 ? 2 : 0,
            maximumFractionDigits: 2,
          }),
    date = (v, short = false) =>
      v && isFinite(+new Date(v))
        ? new Date(v).toLocaleString('en-GB', {
            timeZone: 'Africa/Lagos',
            day: 'numeric',
            month: 'short',
            ...(short ? {} : { year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          })
        : '—',
    cap = (x) =>
      String(x || '—')
        .replaceAll('_', ' ')
        .replace(/^./, (c) => c.toUpperCase()),
    enc = encodeURIComponent,
    params = new URLSearchParams(location.search);
  const groups = [
    [
      'Workspace',
      ['dashboard', 'Overview', 'layout-dashboard'],
      ['analysis', 'Analytics', 'chart-no-axes-combined'],
      [
        'transactions',
        'Transactions',
        'arrow-right-left',
        ['settlement', 'Settlement centre'],
        ['pending-transactions', 'Pending orders'],
        ['ck-transactions', 'CK lookup'],
        ['josseyfey-refund', 'Josseyfey refunds'],
      ],
      ['user', 'Customers', 'users', ['sessions', 'Sessions'], ['terms', 'Terms acceptance']],
      [
        'manual-funding',
        'Wallets',
        'wallet',
        ['virtual-accounts', 'Virtual accounts'],
        ['airtime-cash', 'Exchange history'],
      ],
    ],
    [
      'Services',
      ['plan-centre', 'Data plans', 'database'],
      ['provider-balances', 'Providers', 'server'],
      ['price-rules', 'Service pricing', 'tags', ['smm-pricing', 'Social pricing']],
    ],
    [
      'Engagement',
      ['giveaways', 'Giveaways', 'gift', ['spin-chance', 'Spin chances']],
      ['referrals', 'Referrals', 'share-2', ['campaign', 'Campaigns']],
      [
        'notifications',
        'Announcements',
        'megaphone',
        ['push-notifications', 'Push notifications'],
        ['emails', 'Emails'],
        ['bot-manager', 'WhatsApp bot'],
      ],
    ],
    [
      'Administration',
      ['staff', 'Staff & access', 'users'],
      ['api-keys', 'Developer tools', 'code', ['webhooks', 'Webhooks']],
      ['maintenance', 'Settings', 'settings'],
      ['system-health', 'System health', 'activity'],
    ],
  ];
  const tools = [],
    nav = groups
      .map(
        ([g, ...items]) =>
          `<section><h3>${g}</h3>${items
            .map(([key, name, icon, ...children]) => {
              if (key === 'api-keys') icon = 'key-round';
              const active = children.some((x) => x[0] === page);
              tools.push({ key, name, icon, g }, ...children.map(([key, name]) => ({ key, name, icon, g })));
              return `<div class="navrow ${key === page ? 'current' : ''}"><a href="/admin/${key}" ${key === page ? 'aria-current="page"' : ''}>${i(icon, 19)}${name}</a>${children.length ? `<button class="bare" aria-label="More ${name}" aria-expanded="${active}">${i('chevron-down', 15)}</button>` : ''}</div>${children.length ? `<div class="subs" ${active ? '' : 'hidden'}>${children.map(([k, n]) => `<a ${k === page ? 'aria-current="page"' : ''} href="/admin/${k === 'pending-transactions' ? 'transactions/pending' : k}">${n}</a>`).join('')}</div>` : ''}`;
            })
            .join('')}</section>`,
      )
      .join('');
  const me = tools.find((t) => t.key === page) || {},
    link = (k) => '/admin/' + (k === 'pending-transactions' ? 'transactions/pending' : k),
    brand = `<a class="brand" href="/admin/dashboard"><img alt="" width="35" height="35" src="/admin/assets/brand.svg">IA Café</a>`;
  const badge = (status) => {
    let s = String(status || 'Unknown')
      .toLowerCase()
      .replace(/-api$/, '');
    return `<span class="badge ${/^(completed?|success(ful)?|active|verified|approved|delivered|online|credited|enabled|healthy|accepted|claimed|paid|qualified)$/.test(s) ? 'green' : /fail|error|locked|blocked|reject|offline|expired|declin/.test(s) ? 'red' : /pend|wait|processing|hold|queue|low|review|initiated/.test(s) ? 'amber' : 'neutral'}">${esc(cap(s))}</span>`;
  };
  const field = (name, label, type = 'text', value = '', attrs = '') =>
      `<label>${esc(label)}${
        Array.isArray(type)
          ? `<select name="${name}" ${attrs}>${type
              .map((o) => {
                let [v, l] = Array.isArray(o) ? o : [o, cap(o)];
                return `<option value="${esc(v)}" ${String(value) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
              })
              .join('')}</select>`
          : type === 'textarea'
            ? `<textarea name="${name}" ${attrs}>${esc(value)}</textarea>`
            : `<input type="${type}" name="${name}" value="${esc(value)}" ${attrs}>`
      }</label>`,
    facts = (o) =>
      `<dl>${Object.entries(o)
        .map(([k, v]) => `<div><dt>${esc(cap(k))}</dt><dd>${esc(v ?? '—')}</dd></div>`)
        .join('')}</dl>`;
  function toast(t, bad = false) {
    const a = document.createElement('div');
    a.className = 'snack ' + (bad ? 'bad' : '');
    a.setAttribute('role', 'status');
    a.innerHTML = i(bad ? 'circle-alert' : 'circle-check') + `<span>${esc(t)}</span>`;
    document.body.append(a);
    setTimeout(() => a.remove(), 4500);
  }
  async function api(path, body, method = body ? 'POST' : 'GET') {
    const r = await fetch(path.startsWith('/') ? path : '/api/admin/' + path, {
      method,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(page==='settlement'?{'X-IA-Settlement':'1'}:{}),
        ...((page==='staff'||page==='work')?{'X-IA-Team':'1'}:{}),
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    }).catch(() => {
      throw Error('Network interrupted. Check the record before retrying.');
    });
    const a = await r.json().catch(() => null);
    if (r.status === 401) throw Error('Session not authorised. Sign in again.');
    if (!r.ok || !a || a.success === false)
      throw Error(a?.msg || a?.message || `Request failed (${r.status}). Check the record before retrying.`);
    return a;
  }
  function dialog(title, html, cls = '') {
    const d = document.createElement('dialog');
    d.className = 'popup ' + cls;
    d.setAttribute('aria-label', title);
    d.innerHTML = `<div class="spread pophead"><h2>${esc(title)}</h2><button type="button" class="bare" aria-label="Close">${i('x')}</button></div><div class="popbody">${html}</div>`;
    document.body.append(d);
    d.querySelector('button').onclick = () => d.close();
    d.onclose = () => d.remove();
    d.showModal();
    return d;
  }
  function form(title, html, action, submit, cls = '') {
    let d = dialog(
      title,
      `<form class="stack">${html}<p role="alert" class="warn"></p><div class="formend"><button type="button" data-cancel>Cancel</button><button class="primary">${esc(action)}</button></div></form>`,
      cls,
    );
    let f = d.querySelector('form');
    f.querySelector('[data-cancel]').onclick = () => d.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (f.dataset.busy) return;
      f.dataset.busy = '1';
      d.oncancel = (e) => e.preventDefault();
      const values = Object.fromEntries(new FormData(f));
      all('button', d).forEach((n) => (n.disabled = true));
      try {
        let result = await submit(values, f, d);
        if (result !== false) d.close();
      } catch (err) {
        f.querySelector('[role=alert]').textContent = err.message;
      } finally {
        d.oncancel = null;
        delete f.dataset.busy;
        all('button', d).forEach((n) => (n.disabled = false));
      }
    };
    return d;
  }
  function confirmAction(t, m, fn, label = 'Confirm') {
    return form(t, `<p>${esc(m)}</p>`, label, fn);
  }
  function error(el, e, fn) {
    el.innerHTML = `<div class="empty">${i('circle-alert', 26)}<p>${esc(e.message)}</p>${fn ? '<button>Try again</button>' : ''}</div>`;
    if (fn) el.querySelector('button').onclick = fn;
  }
  function heading(title, desc = '', buttons = '') {
    document.title = title + ' · IA Café';
    $('headline').innerHTML =
      `<div><h1>${esc(title)}</h1>${desc ? `<p>${esc(desc)}</p>` : ''}</div><div class="flex">${buttons}</div>`;
  }
  function exportRows(rows, name) {
    if (!rows.length) return toast('No rows to export', true);
    const keys = Object.keys(rows[0]),
      csv = [keys, ...rows.map((x) => keys.map((k) => x[k]))]
        .map((r) =>
          r
            .map((cell) => {
              let v = String(cell ?? '');
              return '"' + (/^[\s]*[=+@-]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"';
            })
            .join(','),
        )
        .join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv' }));
    a.download = name + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function ask(text) {
    return new Promise((resolve) => {
      const d = confirmAction('Please confirm', text, () => resolve(true));
      d.addEventListener('close', () => resolve(false));
    });
  }
  const out = {
    ask,
    $,
    all,
    root,
    page,
    esc,
    i,
    api,
    date,
    num,
    money,
    cap,
    enc,
    params,
    badge,
    field,
    facts,
    dialog,
    form,
    confirmAction,
    toast,
    error,
    heading,
    exportRows,
    link,
    me,
    brand,
  };
  if (page === 'login' || page === 'work') return out;
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<a class="skip" href="#workspace">Skip to content</a><div id="veil" hidden></div><aside id="rail"><div class="railhead">${brand}<span class="adminchip">Admin</span><button class="bare mobile" id="shut" aria-label="Close navigation">${i('x')}</button></div><nav id="navtools">${nav}</nav><div class="railfoot"><a href="/admin/logout">${i('log-out')}Sign out</a></div></aside><header id="mast"><button class="bare" aria-label="Toggle navigation" id="toggleNav">${i('panel-left', 20)}</button><span class="divider"></span><span class="crumb">${me.g} ${i('chevron-right', 14)}</span><strong>${me.name}</strong><button id="findTool" aria-label="Search dashboard">${i('search', 17)}<span>Search pages or records…</span><kbd>${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd></button><button class="bare" aria-label="Alerts" id="alerts">${i('bell', 20)}</button><span class="divider"></span><button id="accountMenu" class="bare" aria-label="Admin menu"><span class="avatar">AD</span><span>Admin</span>${i('chevron-down', 14)}</button></header>`,
  );
  root.setAttribute('tabindex', '-1');
  root.insertAdjacentHTML('afterbegin', '<div id="headline"></div>');
  heading(me.name);
  const mq = matchMedia('(max-width:960px)');
  function drawer(open) {
    document.body.classList.toggle('reveal', open);
    $('veil').hidden = !open;
    $('rail').inert = mq.matches && !open;
    root.inert = $('mast').inert = open;
    $('toggleNav').setAttribute(
      'aria-expanded',
      open || (!mq.matches && !document.body.classList.contains('tight')),
    );
    if (open) $('shut').focus();
  }
  $('toggleNav').onclick = () => {
    if (mq.matches) return drawer(true);
    document.body.classList.toggle('tight');
    drawer(false);
  };
  $('shut').onclick = $('veil').onclick = () => {
    drawer(false);
    $('toggleNav').focus();
  };
  mq.onchange = () => drawer(false);
  drawer(false);
  all('.navrow button').forEach(
    (btn) =>
      (btn.onclick = () => {
        let s = btn.parentNode.nextElementSibling;
        s.hidden = !s.hidden;
        btn.setAttribute('aria-expanded', !s.hidden);
      }),
  );
  const active = document.querySelector('[aria-current=page]');
  if (active) active.scrollIntoView({ block: 'nearest' });
  function palette() {
    const d = dialog(
      'Search IA Café',
      `<input type="search" autofocus placeholder="Find a page, customer or transaction" aria-label="Search IA Café"><div class="choices"></div>`,
    );
    const input = d.querySelector('input');
    input.oninput = () => {
      let q = input.value.trim();
      d.querySelector('.choices').innerHTML =
        tools
          .filter((x) =>
            (x.name + ' ' + x.g + ' ' + x.key + (x.key === 'manual-funding' ? ' credit deposit balance' : ''))
              .toLowerCase()
              .includes(q.toLowerCase()),
          )
          .map((x) => `<a href="${link(x.key)}">${i(x.icon)}${x.name}<small>${x.g}</small></a>`)
          .join('') +
        (q
          ? ['user', 'transactions']
              .map(
                (key, n) =>
                  `<a href="${link(key)}?q=${enc(q)}">${i('search')}Search ${n ? 'transactions' : 'customers'} for “${esc(q)}”</a>`,
              )
              .join('')
          : '');
    };
    input.oninput();
    input.onkeydown = (e) => {
      if (e.key === 'Enter') d.querySelector('a')?.click();
    };
    input.focus();
  }
  $('findTool').onclick = palette;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('veil').hidden) $('shut').click();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) palette();
    }
  });
  $('accountMenu').onclick = () =>
    dialog(
      'Administrator',
      `<div class="choices"><a href="/admin/sessions">${i('monitor-smartphone')}Signed-in sessions</a><a href="/admin/maintenance">${i('settings')}Settings</a><a href="/admin/logout">${i('log-out')}Sign out</a></div>`,
    );
  $('alerts').onclick = async () => {
    const d = dialog('Operational alerts', '<div class="stack">Checking the pending queue…</div>'),
      box = d.querySelector('.stack');
    try {
      const x = await api('transactions/pending?pageSize=1');
      box.innerHTML = `<a class="action" href="/admin/transactions/pending">${i('clock-3')}${num(x.total)} pending orders ${i('arrow-right')}</a><a href="/admin/provider-balances" class="action">${i('server')}Check provider balances ${i('arrow-right')}</a>`;
    } catch (e) {
      error(box, e);
    }
  };
  if ($('pc')) {
    const h = document.querySelector('.pc-head');
    if (h) {
      heading(me.name, h.querySelector('p')?.textContent.trim());
      $('headline').lastElementChild.append(h.querySelector('.pc-flex'));
      h.remove();
    }
  }
  return out;
})();
