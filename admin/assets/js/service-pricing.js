(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    panel = $('panel'),
    modal = $('editor'),
    form = $('form'),
    cash = (n) =>
      n == null ? '—' : Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
    date = (v) => (v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' }) : 'Never');
  let s,
    tab = 'Rates',
    busy = false;
  function el(tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function box(cls, ...kids) {
    const n = el('div', null, cls);
    n.append(...kids);
    return n;
  }
  const hint = (t) => el('div', t, 'hint'),
    note = (t) => el('div', t, 'note'),
    line = (a, b) => box('lineup', hint(a), el('b', b));
  function btn(t, fn, cls) {
    const b = el('button', t, cls);
    b.onclick = fn;
    return b;
  }
  function message(t, bad = false) {
    $('flash').className = bad ? 'note bad' : 'note';
    $('flash').textContent = t;
  }
  async function request(path = '', data) {
    const res = await fetch('/api/admin/price-rules' + path, {
      cache: 'no-store',
      method: data ? 'POST' : 'GET',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-IA-Rates': '1' },
      body: JSON.stringify(data),
    });
    const d = await res.json();
    if (!d.success) throw Error(d.msg || 'Sign in as administrator.');
    return d;
  }
  async function job(fn) {
    if (busy) return;
    busy = true;
    $('problem').textContent = '';
    try {
      await fn();
    } catch (e) {
      if (modal.open) $('problem').textContent = e.message;
      else message(e.message, true);
    } finally {
      busy = false;
    }
  }
  async function refresh(msg = '') {
    s = await request();
    $('fetchOffers').disabled = false;
    render();
    message(msg);
  }
  $('refresh').onclick = () => job(() => refresh());
  $('fetchOffers').onclick = () =>
    job(async () => {
      message('Checking stock and supplier costs…');
      const r = await request('/fetch', { revision: s.revision });
      tab = 'Exam PINs';
      await refresh(`${r.count} offers checked. New cards are off. Changed costs must be approved again.`);
    });
  const live = (x, p) =>
    s.config.provider &&
    s.config.vault &&
    s.fresh &&
    x?.stock &&
    p?.active &&
    p.cost === x.cost &&
    p.name === x.name;
  function render() {
    const count = s.offers.filter((x) =>
      live(
        x,
        s.exam.find((p) => p.id === x.id),
      ),
    ).length;
    $('stats').replaceChildren(
      ...[
        ['Rate rules', s.defs.length],
        ['Exam live', count + ' / ' + s.offers.length],
        ['To review', s.issues.length],
      ].map(([a, b]) => box('sr-tile', el('small', a), el('b', b))),
    );
    $('tabs').replaceChildren(
      ...['Rates', 'Exam PINs', 'Managers', 'History', 'Order review'].map((t) => {
        const b = btn(t, () => {
          tab = t;
          render();
        });
        b.setAttribute('aria-pressed', tab === t);
        return b;
      }),
    );
    panel.replaceChildren();
    const grid = box('prices');
    if (tab === 'Rates') {
      const q = el('input');
      q.type = 'search';
      q.placeholder = 'Find a service…';
      q.setAttribute('aria-label', 'Find a service');
      panel.append(box('bar', q, hint('— means this channel does not use the rule.')), grid);
      q.oninput = () => {
        grid.replaceChildren();
        for (const d of s.defs.filter((d) => d.label.toLowerCase().includes(q.value.trim().toLowerCase()))) {
          const show = (k) =>
            d[k] == null
              ? '—'
              : d.kind.includes('%')
                ? s.rates[k + '_' + d.k] + '%'
                : cash(s.rates[k + '_' + d.k]);
          grid.append(
            box(
              'rate',
              el('span', d.kind, 'tag'),
              el('strong', d.label),
              line('Customer', show('web')),
              line('Developer', show('api')),
              btn('Edit rates', () => edit(d)),
            ),
          );
        }
        if (!grid.childElementCount) grid.append(hint('No matching services.'));
      };
      q.oninput();
      return;
    }
    if (tab === 'Exam PINs') {
      panel.append(
        box(
          'sheet',
          el('h2', 'NaijaResultPins'),
          hint(
            `Token: ${s.config.provider ? 'set' : 'missing'} · Encryption key: ${s.config.vault ? 'set' : 'missing'} · Last fetch (WAT): ${date(s.fetched)}`,
          ),
          note(
            'Fetch at least once every 24 hours. Stale, missing, changed or unavailable offers cannot be sold. Fetching does not replace your approved prices.',
          ),
        ),
        grid,
      );
      for (const id of new Set([...s.offers, ...s.exam].map((x) => x.id))) {
        const x = s.offers.find((v) => v.id === id),
          p = s.exam.find((v) => v.id === id),
          on = live(x, p);
        const b = box(
          'rate',
          el(
            'span',
            on ? 'On sale' : p?.active ? 'On hold' : p ? 'Disabled' : 'New · off',
            on ? 'tag' : 'tag warn',
          ),
          el('strong', (x || p).name),
          hint(`#${id} · ${x?.status || 'Not in feed'}`),
          line('Provider', cash(x?.cost)),
          line('Customer', cash(p?.web)),
          line('Developer', cash(p?.api)),
        );
        if (p && x?.cost && (p.web < x.cost || p.api < x.cost))
          b.append(el('small', 'Below cost · sale blocked', 'warn'));
        if (x?.cost && s.fresh) b.append(btn('Set prices', () => edit(null, x, p)));
        if (p?.active) b.append(btn('Disable', () => preview({ action: 'card', pause: true, id })));
        grid.append(b);
      }
      if (!grid.children.length) grid.append(hint('Fetch exam prices to see available cards.'));
      return;
    }
    const sheet = box('sheet');
    panel.append(sheet);
    if (tab === 'Managers') {
      for (const [title, path, desc] of [
        [
          'Budget Data',
          'plan-centre',
          'Three providers, including VTU 4 · per-plan cost and retail/API prices',
        ],
        ['Social boost', 'smm-pricing', 'Sync to apply markups and select active services'],
        ['Giveaways', 'giveaways', 'Prize settings · airtime and data use current checkout prices'],
        ['Customer price list', '/pricing', 'See the published rates'],
      ]) {
        let a = el('a', title + ' ↗');
        a.href = path.startsWith('/') ? path : '/admin/' + path;
        sheet.append(box('lineup', a, hint(desc)));
      }
      return;
    }
    if (tab === 'History') {
      sheet.append(
        el('h2', 'Restore points'),
        hint(
          'Each approval saves the previous rates and exam listings. Restoring does not change supplier feeds, orders or specialist catalogues.',
        ),
      );
      for (const x of s.history)
        sheet.append(
          box(
            'lineup',
            box('', el('b', x.label), hint(`${date(x.created_at)} WAT · ${x.actor}`)),
            btn('Review restore', () => preview({ action: 'restore', id: x.id })),
          ),
        );
      if (!s.history.length) sheet.append(note('No changes yet.'));
      return;
    }
    sheet.append(
      el('h2', 'Unconfirmed exam orders'),
      hint(
        'Check the provider ledger before any manual settlement. Never place a second order to resolve a timeout.',
      ),
    );
    for (const x of s.issues)
      sheet.append(
        box(
          'sheet',
          el('b', `${x.qty} × ${x.product} · ${cash(x.unit * x.qty)}`),
          hint(`${x.channel} · ${date(x.created_at)} WAT`),
          note(
            `${x.reason || x.state}\nIA: ${x.ref}\nClient: ${x.client_ref}\nProvider: ${x.provider_ref || 'Unconfirmed'}`,
          ),
        ),
      );
    for (const x of s.issues)
      if (x.reason === 'Storing cards')
        sheet.append(
          btn('Retry storage · ' + x.ref, () =>
            open(
              el('h2', 'Recover delivery'),
              note(x.ref + ' · Only retry saving verified cards. No new charge or supplier order.'),
              actions('Retry storage', () =>
                job(async () => {
                  await request('/recover', { ref: x.ref });
                  close();
                  await refresh('Delivery recovered.');
                }),
              ),
            ),
          ),
        );
    if (!s.issues.length) sheet.append(note('No outstanding orders.'));
  }
  function open(...nodes) {
    form.replaceChildren(...nodes);
    $('problem').textContent = '';
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  const close = () => modal.close();
  const actions = (label, fn) => box('bar', btn('Cancel', close), btn(label, fn, 'save'));
  function preview(body) {
    job(async () => {
      const b = { ...body, revision: s.revision },
        r = await request('/review', b);
      open(
        el('h2', 'Review changes'),
        hint(r.label),
        note(r.summary.join('\n')),
        actions('Approve changes', () =>
          job(async () => {
            const a = await request('/apply', { ...b, token: r.token });
            close();
            await refresh('Saved. Restore point #' + a.snapshot + ' is in History.');
          }),
        ),
      );
    });
  }
  function edit(d, x, p) {
    const inputs = {},
      group = box('split'),
      output = note(''),
      check = el('input'),
      body = d ? { action: 'rate', key: d.k } : { action: 'card', id: x.id };
    check.type = 'checkbox';
    check.checked = !!p?.active && !!x?.stock;
    check.disabled = !x?.stock;
    const active = el('label');
    active.append(check, 'Enable on website and API');
    let sample;
    function field(text, value, parent) {
      const l = el('label', text),
        i = el('input');
      i.type = 'number';
      i.min = 0;
      i.step = '0.01';
      i.value = value ?? '';
      i.oninput = calc;
      l.append(i);
      parent.append(l);
      return i;
    }
    const side = (k) => (k === 'web' ? 'Customer' : 'Developer');
    for (const k of ['web', 'api']) {
      if (d && d[k] === null) continue;
      const cell = box('');
      group.append(cell);
      const mode = el('select');
      if (x) {
        for (const [a, b] of [
          ['fixed', 'Fixed ₦'],
          ['add', 'Add ₦'],
          ['markup', 'Markup %'],
        ])
          mode.add(new Option(b, a));
        mode.value = p?.methods?.[k]?.mode || 'fixed';
        mode.onchange = calc;
        mode.setAttribute('aria-label', side(k) + ' method');
        cell.append(mode);
      }
      inputs[k] = {
        mode,
        i: field(side(k), d ? s.rates[k + '_' + d.k] : (p?.methods?.[k]?.value ?? p?.[k]), cell),
      };
    }
    const extra = box('');
    let cost;
    if (d && !d.kind.includes('Threshold')) {
      sample = field('Example amount (₦)', 1000, extra);
      if (d.kind === 'Discount %') {
        sample.readOnly = true;
        cost = field('Supplier cost per ₦1,000 · optional, saved', s.rates['cost_' + d.k], extra);
      }
    }
    function calc() {
      const lines = [];
      for (const [k, { i, mode }] of Object.entries(inputs)) {
        const a = +sample?.value,
          n = +i.value;
        if (!i.value) continue;
        const amount = x
          ? mode.value === 'add'
            ? x.cost + n
            : mode.value === 'markup'
              ? x.cost * (1 + n / 100)
              : n
          : d.kind === 'Discount %'
            ? a * (1 - n / 100)
            : d.kind === 'Markup %'
              ? Math.ceil((a * (1 + n / 100)) / 10) * 10
              : d.kind === 'Fee %'
                ? (a * n) / 100
                : n;
        const base = x?.cost ?? (cost?.value ? +cost.value : null);
        lines.push(
          `${side(k)} ${d?.kind.includes('Fee') ? 'fee ' : ''}${cash(amount)}${base == null ? '' : amount < base ? ' · Below cost!' : ' · Gross ' + cash(amount - base)}`,
        );
      }
      output.textContent = lines.join('\n');
    }
    open(
      el('h2', d?.label || x.name),
      hint(
        x
          ? 'Provider cost ' + cash(x.cost)
          : d.kind +
              ' · Maximum ' +
              d.max +
              (d.label.includes('Deposit') ? ' · Only if provider settlement and fees are absent.' : ''),
      ),
      group,
      x ? active : extra,
      output,
      actions('Review changes', () => {
        for (const [k, { i, mode }] of Object.entries(inputs))
          body[k] = x ? { mode: mode.value, value: i.value } : i.value;
        if (x) body.active = check.checked;
        if (cost) body.cost = cost.value;
        preview(body);
      }),
    );
    calc();
  }
  job(() => refresh());
})();
