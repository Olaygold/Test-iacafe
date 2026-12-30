(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    page = $('planPage'),
    dialog = $('planDialog'),
    body = $('dialogBody'),
    msg = $('planMessage'),
    tabs = [
      'Overview',
      '247API Plans',
      '2FAST Plans',
      'All plans',
      'Networks',
      'Pricing Rules',
      'Monitoring',
      'Sync history',
      'Backups',
      'Change History',
      'Settings',
      'Original plans',
    ];
  let tab = 0,
    num = 1,
    filter = {},
    info,
    list = [],
    chosen = new Set(),
    ticket = 0,
    busy = false,
    logMode = 'price';
  const esc = (x) =>
      String(x ?? '').replace(
        /[&<>"']/g,
        (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
      ),
    money = (n) => (n == null ? '—' : '₦' + (n / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })),
    at = (s) =>
      s
        ? new Date(s).toLocaleString('en-GB', {
            timeZone: 'Africa/Lagos',
            dateStyle: 'medium',
            timeStyle: 'short',
          }) + ' WAT'
        : 'Never',
    pretty = (d) => `<pre>${esc(JSON.stringify(d, null, 2))}</pre>`,
    btn = (label, op, v = '', cls = '') =>
      `<button type="button" class="${cls}" data-op="${op}" data-v="${esc(v)}">${esc(label)}</button>`,
    badge = (t, on) => `<span class="chip ${on ? 'ok' : ''}">${esc(t)}</span>`,
    box = (title, html) => `<div class="sheet"><h2>${esc(title)}</h2>${html}</div>`,
    tools = (s) => `<div class="tools">${s}</div>`,
    fields = (s) => `<div class="fields">${s}</div>`,
    empty = '<p>Nothing to show yet.</p>';
  const inp = (k, t, v = '', type = 'text') =>
      `<label>${esc(t)}<input name="${k}" type="${type}" value="${esc(v)}" ${type === 'number' ? 'step="0.01"' : ''}></label>`,
    tick = (k, t, v = false) =>
      `<label><input type="checkbox" name="${k}" ${v ? 'checked' : ''}>${esc(t)}</label>`,
    sel = (k, t, values, v) =>
      `<label>${esc(t)}<select name="${k}">${Object.entries(values)
        .map(
          ([id, label]) =>
            `<option value="${esc(id)}" ${String(v) === id ? 'selected' : ''}>${esc(label)}</option>`,
        )
        .join('')}</select></label>`,
    opt = (a) => Object.fromEntries(a.map((s) => [s, s])),
    amt = (k, t, v) => inp(k, t + ' · ₦', v == null ? '' : v / 100, 'number');
  const providerOpts = () => Object.fromEntries(info.health.map((p) => [p.id, p.label])),
    categories = () => opt([...new Set(info.groups.map((g) => g.category))]),
    providerSel = (v, any = false) =>
      sel('provider', 'Provider', { ...(any ? { '': 'All' } : {}), ...providerOpts() }, v),
    name = (id) => providerOpts()[id] || id;
  async function api(path, data) {
    const r = await fetch('/api/admin/plan-centre/' + path, {
      headers: { 'X-IA-Console': '1', 'Content-Type': 'application/json' },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.success) throw Error(d.msg || 'Could not complete request. Refresh and try again.');
    return d;
  }
  function error(e) {
    (dialog.open ? $('planError') : msg).textContent = e.message;
  }
  function modal(title, html) {
    $('planTitle').textContent = title;
    $('planError').textContent = '';
    body.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function values(f) {
    const a = Object.fromEntries(new FormData(f));
    for (const el of f.elements) {
      const k = el.name;
      if (!k) continue;
      if (el.type === 'checkbox') a[k] = el.checked;
      else if (
        [
          'web',
          'api',
          'amount',
          'cost',
          'fees',
          'fee',
          'low',
          'floor',
          'round',
          'profit',
          'fixed',
          'add',
          'bps',
          'rise',
          'min',
          'max',
        ].includes(k)
      ) {
        a[k] = el.value === '' ? null : Math.round(+el.value * 100);
      } else if (['network', 'stale', 'minutes', 'priority', 'target'].includes(k)) a[k] = Number(el.value);
    }
    return a;
  }
  function form(title, initial, html = '', direct = false) {
    modal(
      title,
      `<form id="changePlans">${html}<label>Reason · at least 5 characters<textarea name="reason" required maxlength="350" minlength="5"></textarea></label><p>Actions are logged against your owner account. Do not enter credentials or customer details.</p><button class="go">${direct ? 'Run check' : 'Preview changes'}</button></form>`,
    );
    $('changePlans').onsubmit = (e) => {
      e.preventDefault();
      const data = { ...initial, ...values(e.target) };
      guard(async () => {
        if (direct) {
          const a = await api(data.action, data);
          modal(
            'Result',
            pretty(a) +
              `<p>${a.error ? 'The previous catalogue is unchanged.' : 'No purchase was sent.'}</p>`,
          );
          await load();
          return;
        }
        const preview = await api('preview', data);
        modal(
          'Review changes',
          `<p>${esc(data.reason)} · revision ${esc(preview.rev)}. Money in details is in kobo. No changes saved yet.</p>${preview.changes.map((d) => (d.id && d.after?.web !== undefined ? `<article><b>#${esc(d.id)} ${esc(d.name)}</b><p>Web ${money(d.before.web)} → ${money(d.after.web)} · API ${money(d.before.api)} → ${money(d.after.api)}</p>${d.after.web_net != null ? `Net ${money(d.before.web_net)} → ${money(d.after.web_net)} · API net ${money(d.after.api_net)}` : ''}<details><summary>All fields</summary>${pretty(d)}</details></article>` : pretty(d))).join('')}${tools('<button id="applyPlan" class="go">Confirm & save</button><button id="cancelPlan">Cancel</button>')}`,
        );
        $('cancelPlan').onclick = () => dialog.close();
        $('applyPlan').onclick = () =>
          guard(async () => {
            const r = await api('commit', { ...data, token: preview.token });
            dialog.close();
            msg.textContent = `Saved · snapshot #${r.snapshot}.`;
            chosen.clear();
            await load();
          });
      });
    };
  }
  async function guard(fn) {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      error(e);
    } finally {
      busy = false;
    }
  }
  function hub() {
    return `<div class="line"><div><small>BUDGET DATA</small><h2>Fetch provider plans</h2></div>${btn('Original plans · ' + (info.legacy || []).reduce((a, r) => a + r.total, 0), 'tab', 11)}</div><div class="pair">${info.health
      .map((p) => {
        const g = info.groups.filter((r) => r.provider === p.id),
          sum = (k) => g.reduce((a, r) => a + r[k], 0);
        return `<article><div class="line"><h3>${esc(p.label)}</h3>${badge(!p.key ? 'Key missing' : p.error ? 'Check connection' : p.authenticated ? 'Connected' : 'Not synced', p.authenticated && !p.error)}</div><p><b>${sum('total')} imported · ${sum('live')} sellable</b><br>${p.key ? 'Last import: ' + at(p.success) : 'Set ' + esc(p.env) + ' on the server.'}</p>${p.error ? `<small>${esc(p.error)} ${p.http || ''}</small>` : ''}${tools(btn('Fetch plans', 'fetch', p.id, 'go') + btn('View plans', 'open', p.id) + btn('Settings', 'settings', p.id))}</article>`;
      })
      .join(
        '',
      )}</div><small>Fetching updates the catalogue, not customer prices. Review costs and prices, allow sales in Settings, then publish selected plans.</small>`;
  }
  function summary() {
    const sum = (k) => info.groups.reduce((n, g) => n + g[k], 0),
      metrics = {
        Sellable: sum('live'),
        'Total plans': sum('total'),
        Enabled: sum('active'),
        Disabled: sum('total') - sum('active'),
        'New · 7 days': sum('fresh'),
        'Pending review': sum('pending'),
        Unavailable: sum('unavailable'),
        Missing: sum('missing'),
        Unverified: sum('unverified'),
        Stale: sum('stale'),
        Loss: sum('loss'),
        'Low margin': sum('low'),
        'Break-even': sum('zero'),
        'Cost up': sum('increased'),
      };
    return `<div class="line"><h2>Catalogue health</h2>${tools(badge('Checkout ' + (info.checkout ? 'on' : 'held'), info.checkout) + badge('Data switch ' + (info.service ? 'on' : 'off'), info.service) + badge('API ' + (info.api ? 'on' : 'held'), info.api) + badge('Jobs ' + (info.jobs ? 'on' : 'off'), info.jobs))}</div><div class="tiles">${Object.entries(
      metrics,
    )
      .map(
        ([t, n], i) =>
          `<div class="stat ${!i ? 'lead' : n && i >= 6 ? 'warn' : ''}"><small>${t}</small><b>${n}</b></div>`,
      )
      .join('')}</div><div class="pair">${box(
      'Managed plans by network',
      Object.entries(info.networks)
        .map(([id, n]) => {
          const a = info.groups.filter((g) => g.network == id),
            count = (k) => a.reduce((s, g) => s + g[k], 0);
          const why = [];
          if (!info.service) why.push('Data is paused in Operations → Availability');
          if (!info.checkout) why.push('Checkout is held on the server');
          if (!count('total')) why.push('No imported plans. Check provider credentials and sync');
          else if (!count('live')) {
            if (
              !info.health.some(
                (p) => a.some((g) => g.provider === p.id) && p.authenticated && p.settings.enabled,
              )
            )
              why.push('Enable and sync a connected provider');
            for (const [key, label] of Object.entries({
              blocked: 'blocked',
              stale: 'stale',
              missing: 'missing',
              unavailable: 'unavailable',
              unverified: 'need cost checks',
              unpriced: 'need both prices',
              pending: 'need approval',
              loss: 'below cost',
            }))
              if (count(key)) why.push(count(key) + ' ' + label);
            if (count('active') < count('total')) why.push(count('total') - count('active') + ' inactive');
          }
          return `<article>${n} · ${count('live')} / ${count('total')}<progress value="${count('live')}" max="${count('total') || 1}"></progress><small>${esc(why.join(' · '))}</small></article>`;
        })
        .join(''),
    )}${box('Provider health', providersView(false))}${box('Recent alerts', activity(info.alerts))}${box('Latest activity', activity(info.recent))}</div>`;
  }
  function activity(items) {
    return (
      items
        .map(
          (a) =>
            `<article>${badge(a.kind || name(a.provider) || 'Alert')} ${esc(a.reason)}<small>${at(a.at)} ${a.id ? ' · #' + a.id : ''}</small></article>`,
        )
        .join('') || empty
    );
  }
  function providersView(sync) {
    return info.health
      .map(
        (p) =>
          `<article><div class="line"><b>${esc(p.label)}</b>${badge(p.settings.enabled ? 'Enabled' : 'Disabled', p.settings.enabled)}</div><p>${p.authenticated ? 'Synced credentials' : p.key ? 'Credentials not synced' : 'Key missing'} · ${p.last_count ?? '—'} plans</p><small>Last success · ${at(p.success)}<br>Last attempt · ${at(p.attempt)}<br>${p.settings.minutes ? `Every ${p.settings.minutes} min · next ${at(p.next_run)}` : 'Manual only'} · HTTP ${p.http ?? '—'}</small>${p.lease_until && Date.parse(p.lease_until) > Date.now() ? badge('Sync in progress', true) : ''}${p.error ? `<p class="warn">${esc(p.error)}</p>` : ''}${tools(btn('Settings', 'settings', p.id) + (sync ? btn('Test connection', 'test', p.id) + btn('Sync now', 'sync', p.id, 'go') : btn('View plans', 'open', p.id)))}</article>`,
      )
      .join('');
  }
  const pager = (more) =>
    tools((num > 1 ? btn('← Previous', 'back') : '') + `Page ${num}` + (more ? btn('Next →', 'next') : ''));
  function filters() {
    return `<form id="planFilter">${fields(inp('q', 'Name, volume, code or ID', filter.q) + (tab === 3 ? providerSel(filter.provider, true) : '') + sel('network', 'Network', { '': 'All', ...info.networks }, filter.network ?? '') + sel('category', 'Category', { '': 'All', ...categories() }, filter.category) + inp('validity', 'Exact validity', filter.validity) + sel('profit', 'Profit', { '': 'All', ...opt(['profitable', 'low', 'zero', 'loss', 'unverified', 'unpriced']) }, filter.profit) + ['active', 'available', 'approved', 'missing', 'stale', 'increased'].map((k) => sel(k, k[0].toUpperCase() + k.slice(1), { '': 'All', true: 'Yes', false: 'No' }, filter[k])).join('') + amt('min', 'Web min', filter.min) + amt('max', 'Web max', filter.max))}${tools('<button class="go">Search</button>' + btn('Clear', 'clear'))}</form>`;
  }
  function plans(d) {
    list = d.items;
    return (
      box(tabs[tab], '<details><summary>Search &amp; filter plans</summary>' + filters() + '</details>') +
      box(
        `${d.total} matching plans`,
        tools(
          btn('Select page', 'select') +
            btn('Clear selection', 'unselect') +
            '<b id="picked">' +
            chosen.size +
            ' selected</b>' +
            ['publish', 'approve', 'enable', 'disable', 'rule', 'reprice']
              .map((a) => btn(a === 'rule' ? 'Group rule' : a[0].toUpperCase() + a.slice(1), 'bulk', a))
              .join(''),
        ) +
          (list
            .map(
              (r) =>
                `<article class="entry"><div><label><input type="checkbox" data-id="${r.id}" ${chosen.has(r.id) ? 'checked' : ''}>${esc(r.name)}</label><small>#${r.id} · ${esc(name(r.provider))} / ${esc(r.code)}<br>${info.networks[r.network]} · ${esc(r.volume)} · ${esc(r.category)} · ${esc(r.validity)}</small></div><div>${money(r.cost)}<small>${r.basis || 'Unverified'} · quoted ${money(r.quote)}</small></div><div>${money(r.web)}<small>API ${money(r.api)}<br>Net ${money(r.net)}</small></div><div>${badge(r.profit, r.profit === 'profitable')}<small>${r.sellable ? 'Sellable' : r.missing ? 'Missing' : !r.available ? 'Unavailable' : r.stale ? 'Stale' : !r.approved ? 'Awaiting review' : r.active ? 'On hold' : 'Disabled'}</small></div>${btn('Manage', 'manage', r.id)}</article>`,
            )
            .join('') || empty) +
          pager(d.total > num * 30),
      )
    );
  }
  function detail(r) {
    const gross = (ch) =>
      r.cost && r[ch]
        ? `${money(r[ch] - r.cost)} · ${(((r[ch] - r.cost) * 100) / r[ch]).toFixed(2)}% of sale`
        : '—';
    modal(
      r.name,
      `<p>#${r.id} · ${esc(name(r.provider))} / ${esc(r.code)} · ${esc(r.category)} · ${esc(r.validity)}</p>${badge(r.profit, r.profit === 'profitable')} ${badge(r.sellable ? 'Sellable' : 'Not sellable', r.sellable)} ${badge(r.approved ? 'Approved' : 'Needs approval', r.approved)} ${badge(r.active ? 'Enabled' : 'Disabled', r.active)}<p>${r.provider === '2fast' ? 'Our price' : 'Price'} ${money(r.quote)} · Telecom ${money(r.telecom)}<br>Verified cost ${money(r.cost)} · Fees ${money(r.fees)}<br>Break-even ${money(r.cost ? r.cost + r.fees : null)}</p><p>Web ${money(r.web)} · Gross ${gross('web')} · Net ${money(r.net)} ${r.web && r.net != null ? '(' + ((100 * r.net) / r.web).toFixed(2) + '%)' : ''}<br>API ${money(r.api)} · Gross ${gross('api')} · Net ${money(r.api_net)} ${r.api && r.api_net != null ? '(' + ((100 * r.api_net) / r.api).toFixed(2) + '%)' : ''}</p>${tools(
        Object.entries({
          ...(r.provider === '2fast' ? { proof: 'Check wallet history' } : {}),
          cost: 'Verify cost',
          edit: 'Edit & price',
          rule: 'Individual rule',
          reprice: 'Recalculate',
          approve: 'Approve',
          enable: 'Enable',
          disable: 'Disable',
          custom: 'Create linked plan',
          ...(r.custom ? { link: 'Change mapping' } : {}),
          ...(r.profit === 'loss' ? { override: 'Authorize loss' } : {}),
        })
          .map(([k, v]) => btn(v, k, r.id))
          .join(''),
      )}<details><summary>Mapping, notes, controlling rules & cost evidence</summary>${pretty(r)}</details>`,
    );
  }
  function groups() {
    return box(
      'Categories & networks',
      `<p>Pausing a group preserves individual settings. A higher-level pause still applies after reopening a category.</p>` +
        info.health
          .map((p) => {
            const g = info.groups.filter((r) => r.provider === p.id);
            return (
              `<h3>${p.label}</h3>` +
              (['network', 'category']
                .map((k) =>
                  [...new Set(g.map((r) => r[k]))]
                    .map((v) => {
                      const paused = info.gates.some(
                        (a) =>
                          a.provider === p.id &&
                          (k === 'network' ? a.network === v && !a.category : !a.network && a.category === v),
                      );
                      return `<article class="line"><div>${esc(k === 'network' ? info.networks[v] : v)}<small>${k} · ${g.filter((r) => r[k] === v).reduce((n, r) => n + r.total, 0)} plans</small></div>${btn(paused ? 'Reopen' : 'Pause', 'gate', JSON.stringify({ provider: p.id, network: k === 'network' ? v : 0, category: k === 'category' ? v : '', blocked: !paused }))}</article>`;
                    })
                    .join(''),
                )
                .join('') || empty)
            );
          })
          .join(''),
    );
  }
  const formula = () =>
    fields(
      inp('bps', 'Markup · %', 0, 'number') +
        amt('add', 'Fixed change', 0) +
        amt('fixed', 'Or fixed sale') +
        amt('floor', 'Minimum sale', 0) +
        amt('profit', 'Min. net profit') +
        amt('round', 'Round up to', 1),
    );
  const explanation =
    '<p>Manual price → individual → group → category → network → provider. Newest rule wins ties. Apply percentage then fixed change, or use a fixed sale instead. Enforce both floors, then round up. Blank minimum profit allows a loss preview. Changes require approval.</p>';
  function rule(initial) {
    form(
      'Pricing rule',
      initial,
      explanation +
        fields(
          (initial.provider ? '' : providerSel()) +
            sel('channel', 'Channel', { web: 'Website', api: 'Developer API' }) +
            (initial.ids
              ? ''
              : sel('scope', 'Scope', opt(['provider', 'category', 'network'])) +
                sel('category', 'For category', categories()) +
                sel('network', 'For network', info.networks)),
        ) +
        formula(),
    );
  }
  function pricing() {
    return (
      box('Pricing rules', explanation + btn('Create rule', 'newRule', '', 'go')) +
      box(
        'Price calculator',
        `<form id="priceCalc">${fields(amt('cost', 'Provider cost') + amt('fees', 'Fees & internal costs', 0))}${formula()}<button>Calculate</button><p id="priceResult"></p></form>`,
      )
    );
  }
  function logs(d, kind) {
    return box(
      {
        price: 'Alerts & price movements',
        orders: 'Transaction cost evidence',
        history: 'Change history',
        sync: 'Synchronization log',
        rules: 'Rule register',
        snapshots: 'Saved snapshots',
      }[kind],
      '<small>Detailed monetary amounts are in kobo. Dates shown in WAT.</small>' +
        (d.items
          .map(
            (r) =>
              `<article><b>${esc([r.kind || r.scope || r.state || 'Snapshot', r.provider, r.id && '#' + r.id, r.channel, r.reason].filter(Boolean).join(' · '))}</b><small>${at(r.at || r.created)} · ${esc(r.actor || r.reference || '')} ${r.seq ? '#' + r.seq : ''}</small>${kind === 'snapshots' ? tools(btn('Inspect', 'inspect', r.seq) + btn('Compare & restore', 'restore', r.seq)) : kind === 'rules' && r.enabled ? btn('Retire rule', 'retire', JSON.stringify([r.provider, r.seq])) : kind === 'orders' && r.state === 'pending' ? btn('Check status', 'review', r.reference) : ''}${r.details?.difference != null ? `<p>${money(r.details.old)} → ${money(r.details.new)} · ${money(r.details.difference)} (${r.details.percent}%)</p>` : ''}<details><summary>Details</summary>${pretty(r)}</details></article>`,
          )
          .join('') || empty) +
        pager(d.items.length === 30),
    );
  }
  async function load() {
    const own = ++ticket;
    const data = await api('overview');
    if (own !== ticket) return;
    info = data;
    $('fetchHub').innerHTML = tab <= 3 ? hub() : '';
    let html = '';
    if (!tab) html = summary();
    else if (tab <= 3) {
      const params = new URLSearchParams({
        page: num,
        ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v !== '' && v != null)),
      });
      if (tab !== 3) params.set('provider', tab === 1 ? '247api' : '2fast');
      const result = await api('plans?' + params);
      if (own !== ticket) return;
      html = plans(result);
    } else if (tab === 4) html = groups();
    else if (tab === 11) {
      const d = await api('saved?page=' + num);
      if (own !== ticket) return;
      html = box(
        'Original Budget Data plans',
        `<p>Read-only records from before the upgrade. A matching code does not confirm price or availability.</p>` +
          (d.items
            .map(
              (r) =>
                `<article class="entry"><div>#${r.id} · ${esc(r.name)}<small>${esc(r.network_name)} · ${esc(r.provider)} / ${esc(r.code)}</small></div><div>Web ${money(r.user_price == null ? null : r.user_price * 100)}</div><div>API ${money(r.api_user_price == null ? null : r.api_user_price * 100)}</div>${badge(r.matched ? 'Code matched' : 'Not matched', r.matched)}${btn('Open provider', 'open', r.provider === 'VTU 2' ? '247api' : '2fast')}</article>`,
            )
            .join('') || empty) +
          pager(d.more),
      );
    } else if (tab === 10)
      html = box(
        'Provider settings',
        '<p>Keys stay in server environment variables. Save routing changes disabled, then test and synchronize before enabling.</p>' +
          providersView(false),
      );
    else {
      const kind = { 5: 'rules', 6: logMode, 7: 'sync', 8: 'snapshots', 9: 'history' }[tab];
      const d = await api(`log?kind=${kind}&page=${num}`);
      if (own !== ticket) return;
      html =
        (tab === 5
          ? pricing()
          : tab === 6
            ? tools(btn('Price changes', 'mode', 'price') + btn('Transaction evidence', 'mode', 'orders'))
            : tab === 7
              ? box('Provider synchronization', providersView(true))
              : tab === 8
                ? btn('Create snapshot', 'snapshot', '', 'go')
                : '') + logs(d, kind);
    }
    page.innerHTML = html;
    page.dataset.ready = tab;
    const search = $('planFilter');
    if (search)
      search.onsubmit = (e) => {
        e.preventDefault();
        filter = values(search);
        if (!filter.network) delete filter.network;
        num = 1;
        load().catch(error);
      };
    if ($('priceCalc'))
      $('priceCalc').onsubmit = (e) => {
        e.preventDefault();
        guard(async () => {
          const r = await api('calculate', values(e.target));
          $('priceResult').textContent =
            `Sell ${money(r.amount)} · Gross ${money(r.gross)} · Net ${money(r.net)} (${r.margin}%) · Safe minimum ${money(r.safe)}`;
        });
      };
  }
  function open(i) {
    tab = i;
    num = 1;
    filter = {};
    chosen.clear();
    msg.textContent = '';
    page.textContent = 'Loading…';
    delete page.dataset.ready;
    $('planTabs').innerHTML = tabs
      .map(
        (t, j) => `<button data-op="tab" data-v="${j}" ${i === j ? 'aria-current="page"' : ''}>${t}</button>`,
      )
      .join('');
    $('planTabs').querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'center' });
    load().catch(error);
  }
  $('dismissPlan').onclick = () => dialog.close();
  $('reloadPlans').onclick = () => load().catch(error);
  page.onchange = (e) => {
    if (e.target.dataset.id) {
      chosen[e.target.checked ? 'add' : 'delete'](+e.target.dataset.id);
      $('picked').textContent = chosen.size + ' selected';
    }
  };
  $('planDesk').addEventListener('click', (e) => {
    const el = e.target.closest('button[data-op]');
    if (!el || busy) return;
    const { op, v } = el.dataset;
    guard(async () => {
      if (op === 'fetch') {
        const label = name(v);
        el.disabled = true;
        el.textContent = 'Fetching…';
        msg.textContent = 'Contacting ' + label + '…';
        try {
          const r = await api('sync', { provider: v, reason: 'Owner requested Budget Data import' });
          const tips = {
            key_missing: 'Set the provider key on Render and redeploy.',
            authentication_rejected: 'Check the key and authorization in Settings.',
            invalid_records: 'The response contained invalid plan fields or prices.',
            review_fourth_network:
              'Existing 9mobile plans found. Confirm provider support before enabling TWOFAST_9MOBILE.',
            incomplete_network: 'A network was incomplete. Check provider coverage and counts.',
            unrecognised_247_envelope: 'The provider did not return a plan list. Check the route.',
            database_permission: 'Check database permissions.',
            catalogue_id_conflict: 'Review duplicate plan IDs.',
          };
          msg.textContent = r.ok
            ? `${label}: ${r.fetched} fetched · ${r.new} new · ${r.updated} changed · ${r.unchanged} unchanged · ${r.missing} missing. ` +
              Object.entries(r.networks || {})
                .map(([n, c]) => n + ' ' + c)
                .join(' · ')
            : `${label}: ${r.error} ${r.http ? '(HTTP ' + r.http + ')' : ''}. ${tips[r.error] || 'Review provider sync history.'} Previous catalogue retained.`;
          chosen.clear();
          await load();
          msg.scrollIntoView({ block: 'nearest' });
        } finally {
          el.disabled = false;
          el.textContent = 'Fetch plans';
        }
        return;
      }
      if (op === 'tab') return open(+v);
      if (op === 'open') return open(v === '247api' ? 1 : 2);
      if (op === 'clear') return open(tab);
      if (op === 'mode') {
        logMode = v;
        num = 1;
        return load();
      }
      if (op === 'next' || op === 'back') {
        num += op === 'next' ? 1 : -1;
        return load();
      }
      if (['select', 'unselect'].includes(op)) {
        if (op === 'select') list.forEach((r) => chosen.add(r.id));
        else chosen.clear();
        page.querySelectorAll('[data-id]').forEach((c) => (c.checked = chosen.has(+c.dataset.id)));
        $('picked').textContent = chosen.size + ' selected';
        return;
      }
      if (op === 'settings') {
        const p = info.health.find((p) => p.id === v),
          s = p.settings;
        return form(
          p.label + ' settings',
          { action: op, provider: v },
          `<p>Server variable <b>${p.env}</b> · ${p.key ? 'present' : 'missing'}. No key is stored here. A route or fee change disables affected plans for review.</p>` +
            tick('enabled', 'Allow approved sales', s.enabled) +
            fields(
              (v === '247api'
                ? sel('path', 'Catalogue route', opt(['/api/data_plans', '/api/data/data_plans']), s.path) +
                  sel('auth', 'Authorization', opt(['Bearer', 'Token']), s.auth)
                : '') +
                sel(
                  'minutes',
                  'Schedule',
                  {
                    0: 'Manual',
                    15: '15 minutes',
                    30: '30 minutes',
                    60: 'Hourly',
                    360: '6 hours',
                    720: '12 hours',
                    1440: 'Daily',
                  },
                  s.minutes,
                ) +
                inp('stale', 'Stale after · hours', s.stale, 'number') +
                amt('fee', 'Fee per sale', s.fee) +
                amt('low', 'Low profit below', s.low) +
                inp('rise', 'Critical increase · %', s.rise / 100, 'number'),
            ),
        );
      }
      if (op === 'sync' || op === 'test')
        return form(
          op === 'sync' ? 'Import catalogue' : 'Check connection',
          { action: 'sync', provider: v, test: op === 'test' },
          `<p>${esc(name(v))} · Catalogue read only. ${op === 'test' ? 'No plan changes.' : 'New plans remain disabled. Changes in cost or identity suspend affected plans.'}</p>`,
          true,
        );
      if (op === 'snapshot') return form('Create snapshot', { action: op });
      if (op === 'inspect') return modal('Snapshot #' + v, pretty((await api('snapshot/' + v)).result));
      if (op === 'restore') {
        modal(
          'Compare snapshot #' + v,
          `<p>Full restore includes settings, mappings, gates and rules. Newer plans will be disabled, not deleted. Selective restore applies only to plan controls and mapping. Live cost evidence is never rewound.</p>${inp('savedIds', 'Selective · comma-separated plan IDs')}${tools(btn('Selected IDs', 'partial', v) + btn('Full comparison', 'full', v))}`,
        );
        return;
      }
      if (['partial', 'full'].includes(op)) {
        const ids = op === 'partial' ? body.querySelector('input').value.split(',').map(Number) : [];
        return form('Restore #' + v, { action: 'restore', snapshot: +v, ids, full: op === 'full' });
      }
      if (op === 'gate') return form('Change availability', { action: op, ...JSON.parse(v) });
      if (op === 'review')
        return form(
          'Query reference',
          { action: op, reference: v },
          '<p>Status only. A verified result may settle the original order.</p>',
          true,
        );
      if (op === 'newRule') return rule({ action: 'rule' });
      if (op === 'retire') {
        const [provider, seq] = JSON.parse(v);
        return form('Retire rule', { action: op, provider, seq });
      }
      const bulk = op === 'bulk',
        r = bulk ? list.find((p) => chosen.has(p.id)) : list.find((p) => p.id === +v);
      if (!r) throw Error('Select at least one plan on this page.');
      if (op === 'manage') return detail(r);
      const action = bulk ? v : op,
        initial = {
          action,
          ids: bulk ? [...chosen] : [r.id],
          provider: r.provider,
          scope: bulk ? 'group' : 'individual',
        };
      if (action === 'rule') return rule(initial);
      let html = `<p>${name(r.provider)} · ${initial.ids.length} selected</p>`;
      if (action === 'publish')
        html +=
          '<p>This approves and enables the selected plans for web and API. Check each price before confirming. Only verified, non-loss plans can be published here.</p>';
      if (action === 'proof')
        return form(
          'Check 2FAST wallet history',
          { action: 'verify-debit', id: r.id },
          '<p>Use a completed order for this exact mapping. This does not change prices or send a purchase.</p>' +
            inp('reference', 'Provider reference'),
          true,
        );
      if (action === 'cost')
        html +=
          `<p>Quoted ${money(r.quote)} · Telecom ${money(r.telecom)}. Confirm the wallet charge using an independently checked transaction, not a price label. All plans linked to this source will be disabled for reapproval.</p>` +
          fields(
            sel('basis', 'Verified basis', {
              actual: 'Actual debit',
              quote: r.provider === '2fast' ? 'Our price' : 'Price',
              ...(r.telecom ? { telecom: 'Telecom price' } : {}),
            }) + amt('amount', 'Verified cost'),
          ) +
          inp('evidence', 'Evidence reference · no keys, PINs or personal data') +
          tick('attest', 'I verified this cost against an actual wallet debit or provider statement.');
      if (action === 'edit' || action === 'custom')
        html += inp('name', 'Customer name', r.name) + inp('description', 'Description', r.description);
      if (action === 'edit')
        html +=
          inp('notes', 'Internal notes', r.notes) +
          fields(
            inp('priority', 'Display order', r.priority, 'number') +
              amt('fee', 'Extra internal cost', r.fee) +
              ['web', 'api']
                .map(
                  (ch) =>
                    tick('manual_' + ch, 'Manual ' + ch, r['manual_' + ch]) + amt(ch, ch + ' price', r[ch]),
                )
                .join(''),
          ) +
          '<p>Only checked manual prices are changed. Unchecking keeps the current sale until you recalculate. Editing disables this plan pending approval.</p>';
      if (action === 'link')
        html +=
          inp('target', 'Equivalent source plan ID', '', 'number') +
          tick('confirmEquivalent', 'I checked identity, delivery and restrictions');
      if (action === 'override')
        html += tick('acceptLoss', 'Accept sale below cost until price or cost changes');
      return form(action[0].toUpperCase() + action.slice(1), initial, html);
    });
  });
  open(0);
})();
