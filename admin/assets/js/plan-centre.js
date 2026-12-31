(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    el = (tag, cls = '', ...children) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      e.append(...children.filter((x) => x != null));
      return e;
    },
    div = (cls, ...xs) => el('div', cls, ...xs),
    b = (t) => el('b', '', t),
    small = (t) => el('small', '', t),
    p = (t) => el('p', '', t),
    h = (t) => el('h2', '', t),
    line = (...x) => div('pc-line', ...x),
    tools = (...x) => div('pc-flex', ...x),
    panel = (...x) => div('pc-panel', ...x),
    badge = (t, tone = '') => el('span', 'pc-dot ' + tone, t),
    foot = (...x) => div('pc-foot', ...x);
  const view = $('pcView'),
    dialog = $('pcModal'),
    form = $('pcForm'),
    status = $('pcAlert'),
    error = $('pcError');
  const brands = { 'VTU 2': '247API', 'VTU 3': '2FAST', 'VTU 4': 'RBS' },
    nets = { 1: 'MTN', 2: 'Glo', 3: '9mobile', 4: 'Airtel' },
    tiers = { user_price: 'User', api_user_price: 'API', vtu_owner_price: 'VTU owner' },
    modes = { fixed: 'Fixed ₦', discount: '% off telecom', markup: '% on cost', add: '₦ on cost' };
  const money = (n) =>
      n == null || n === '' || !Number.isFinite(Number(n))
        ? '—'
        : '₦' +
          Number(n).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    when = (t) =>
      t
        ? new Date(t).toLocaleString('en-NG', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'Africa/Lagos',
          }) + ' WAT'
        : 'Not fetched',
    off = (tele, v) =>
      tele > 0 && v > 0
        ? `${Math.abs((1 - v / tele) * 100)
            .toFixed(2)
            .replace(/\.00$/, '')}% ${v > tele ? 'above' : 'off'}`
        : 'No list price',
    info = (title, sub) => div('', b(title), small(sub));
  let state,
    page = 'Catalogue',
    busy = false,
    provider = '',
    chosen = new Set(),
    filters = { q: '', net: '', category: '', flag: '', order: 'name' },
    cursor = 0,
    offerPage = 0,
    feed = null,
    offerSelection = new Set(),
    pendingProvider = '',
    offerStatus = '',
    offerQuery = '';
  function notice(t = '', bad = false) {
    status.textContent = t;
    status.className = bad ? 'pc-warn' : '';
    if (bad) status.scrollIntoView({ block: 'nearest' });
  }
  function report(e) {
    if (dialog.open) {
      error.textContent = e.message;
      error.scrollIntoView({ block: 'nearest' });
    } else notice(e.message, true);
  }
  async function go(fn, button) {
    if (busy) return;
    busy = true;
    error.textContent = '';
    const name = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = 'Please wait…';
    }
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      busy = false;
      if (button) {
        button.disabled = false;
        button.textContent = name;
      }
    }
  }
  function btn(t, fn, primary = false) {
    const e = el('button', primary ? 'pc-primary' : '', t);
    e.type = 'button';
    e.onclick = () => go(fn, e);
    return e;
  }
  function input(value = '', placeholder = '', type = 'text') {
    const i = el('input');
    i.type = type;
    i.value = value ?? '';
    i.placeholder = placeholder;
    if (type === 'number') {
      i.min = '0';
      i.step = '0.01';
      i.inputMode = 'decimal';
    }
    return i;
  }
  function select(entries, value) {
    const s = el('select');
    for (const [id, name] of Object.entries(entries)) s.add(new Option(name, id));
    s.value = String(value ?? '');
    return s;
  }
  const label = (t, x) => el('label', '', t, x),
    check = (t, value, fn) => {
      const i = input('', '', 'checkbox');
      i.checked = value;
      i.onchange = () => fn(i.checked);
      return el('label', '', i, t);
    };
  function modal(title, ...nodes) {
    $('pcTitle').textContent = title;
    form.replaceChildren(...nodes.filter((x) => x != null));
    error.textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  $('pcClose').onclick = () => {
    if (!busy) dialog.close();
  };
  dialog.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  async function api(path = '', body) {
    const r = await fetch('/api/admin/plan-centre' + path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-IA-Plans': '1', Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data)
      throw Error(
        data?.message || `Could not confirm the result (HTTP ${r.status}). Reload before retrying.`,
      );
    return data;
  }
  const draft = (x) => !x.active && x.methods?._draft === true;
  const offerKey = (x) => [x.provider, x.network_id, String(x.data_plan).trim()].join('|');
  let quotes = new Map();
  const missing = (x) => !(x.provider_price > 0) || Object.keys(tiers).some((k) => !(x[k] > 0));
  const losses = (x, price = x.provider_price) =>
    Object.keys(tiers)
      .filter((k) => x[k] > 0 && x[k] < price)
      .map((k) => `${tiers[k]}: ${money(price - x[k])} below cost`);
  const loss = (x) => losses(x).length > 0;
  const risk = (x) => {
    const q = quotes.get(offerKey(x));
    return q && q.provider_price !== x.provider_price && losses(x, q.provider_price).length > 0;
  };
  function details(x) {
    const out = div('');
    const quote = quotes.get(offerKey(x));
    if (missing(x))
      out.append(
        small(
          'Missing or zero: ' +
            [
              ...(!(x.provider_price > 0) ? ['cost'] : []),
              ...Object.keys(tiers)
                .filter((k) => !(x[k] > 0))
                .map((k) => tiers[k]),
            ].join(', '),
        ),
      );
    if (loss(x)) out.append(el('small', 'pc-neg', losses(x).join(' · ')));
    if (risk(x))
      out.append(
        el(
          'small',
          'pc-neg',
          `Latest offer ${money(quote.provider_price)} · ${losses(x, quote.provider_price).join(' · ')}`,
        ),
      );
    return out;
  }
  function choose(flag) {
    page = 'Catalogue';
    provider = '';
    filters = { q: '', net: '', category: '', flag, order: 'name' };
    cursor = 0;
    chosen.clear();
    notice();
    render();
    view.scrollIntoView({ block: 'start' });
  }
  const banner = div('');
  banner.setAttribute('aria-live', 'polite');
  $('pcNav').after(banner);
  function notify() {
    const live = state.rows.filter((x) => x.active);
    const below = live.filter(loss).length,
      unknown = live.filter(missing).length,
      latest = live.filter(risk).length,
      newCount = state.rows.filter(draft).length;
    banner.replaceChildren(
      line(
        tools(
          btn(
            `New plans · ${newCount}`,
            () => choose('draft'),
            filters.flag === 'draft' && page === 'Catalogue',
          ),
          below ? btn(`Below cost · ${below}`, () => choose('loss')) : null,
          latest ? btn(`Supplier price risk · ${latest}`, () => choose('risk')) : null,
          unknown ? btn(`Missing prices · ${unknown}`, () => choose('missing')) : null,
        ),
      ),
    );
    if (below || latest)
      banner.append(
        el(
          'p',
          'pc-neg',
          [below?'Some live prices are below your saved cost.':'',latest?'A supplier quote exceeds a live selling price.':'','Check the affected tiers before selling.'].filter(Boolean).join(' '),
        ),
      );
    if (unknown)
      banner.append(
        small('Missing or zero prices need checking. They are not counted as confirmed losses.'),
      );
  }
  const costProblem = (x) => missing(x) || loss(x) || risk(x),
    stat = (title, value, hint) => div('pc-stat', small(title), b(String(value)), small(hint));
  async function load(msg = '') {
    const next = await api();
    if (!Array.isArray(next.rows)) throw Error('Unexpected response. Check the deployment.');
    state = next;
    quotes = new Map((next.quotes || []).map((x) => [offerKey(x), x]));
    chosen.clear();
    feed = null;
    offerSelection.clear();
    cursor = 0;
    $('pcAdd').disabled = false;
    render();
    notice(msg);
  }
  function render() {
    const all = state.rows,
      active = all.filter((x) => x.active).length,
      issues = all.filter((x) => x.active && costProblem(x)).length;
    $('pcStats').replaceChildren(
      stat('Total plans', all.length, 'Across three providers'),
      stat('Live now', active, `${all.length - active} disabled`),
      stat('Cost alerts', issues, 'Live plans to check'),
      stat('Sync protected', all.filter((x) => x.locked).length, 'Manual changes only'),
    );
    $('pcNav').replaceChildren(
      ...['Catalogue', 'Provider sync', 'Snapshots'].map((tab) => {
        const x = btn(tab, () => {
          page = tab;
          notice();
          render();
        });
        if (page === tab) x.setAttribute('aria-current', 'page');
        return x;
      }),
    );
    view.replaceChildren();
    notify();
    if (page === 'Catalogue') catalogue();
    else if (page === 'Provider sync') sync();
    else history();
  }
  function pages(total, start, fn, size = 25) {
    const a = btn('Previous', () => fn(start - 1)),
      z = btn('Next', () => fn(start + 1));
    a.disabled = !start;
    z.disabled = (start + 1) * size >= total;
    return line(
      small(
        total ? `${start * size + 1}–${Math.min((start + 1) * size, total)} of ${total}` : '0 results',
      ),
      tools(a, z),
    );
  }
  function pricing(x, k) {
    const profit = x[k] > 0 && x.provider_price > 0 ? x[k] - x.provider_price : null;
    return div(
      '',
      small(tiers[k]),
      el('b', profit != null && profit < 0 ? 'pc-neg' : '', money(x[k])),
      small(profit == null ? 'Not priced' : `${money(profit)} gross`),
      x.telecom_price > 0 ? small(off(x.telecom_price, x[k])) : null,
    );
  }
  function catalogue() {
    const all = state.rows,
      card = panel(),
      tabs = div('pc-tabs'),
      list = div(''),
      actions = div('');
    const q = input(filters.q, 'Plan name, size or ID', 'search'),
      net = select({ '': 'All networks', ...nets }, filters.net),
      cat = select(
        {
          '': 'All types',
          ...Object.fromEntries(
            [...new Set(all.map((x) => x.data_type).filter(Boolean))].sort().map((t) => [t, t]),
          ),
        },
        filters.category,
      ),
      flag = select(
        {
          '': 'All plans',
          live: 'Live',
          disabled: 'Disabled',
          draft: 'New plans',
          loss: 'Below cost',
          risk: 'Supplier price risk',
          missing: 'Missing prices',
          alert: 'Cost alerts',
          lock: 'Protected',
        },
        filters.flag,
      ),
      order = select(
        {
          name: 'Name A–Z',
          cheap: 'Lowest user price',
          expensive: 'Highest user price',
          margin: 'Lowest user profit',
          new: 'Newest ID',
        },
        filters.order,
      );
    let filtered = [];
    function refresh() {
      chosen.clear();
      cursor = 0;
      draw();
    }
    for (const [k, v] of Object.entries({ q, net, category: cat, flag, order })) {
      v.oninput = () => {
        filters[k] = v.value;
        refresh();
      };
    }
    function controls() {
      const count = chosen.size,
        ids = [...chosen];
      actions.replaceChildren(
        line(
          tools(
            check(
              `Select filtered (${filtered.length})`,
              !!filtered.length && filtered.every((x) => chosen.has(x.id)),
              (yes) => {
                chosen = new Set(yes ? filtered.map((x) => x.id) : []);
                draw();
              },
            ),
            count ? badge(count + ' selected', 'pc-on') : null,
          ),
          tools(
            btn('Export CSV', () => download(filtered.filter((x) => !count || chosen.has(x.id)))),
            btn('Clear filters', () => {
              filters = { q: '', net: '', category: '', flag: '', order: 'name' };
              provider = '';
              chosen.clear();
              cursor = 0;
              render();
            }),
          ),
        ),
      );
      if (count)
        actions.append(
          tools(
            btn('Set prices', () => bulk(ids), true),
            btn('Set category', () => {
              const category = input('', 'e.g. SME');
              const open = () =>
                modal(
                  'Change category',
                  label(`New type for ${ids.length} plans`, category),
                  p('The plan name stays unchanged.'),
                  foot(
                    btn(
                      'Review category',
                      () => review({ type: 'category', ids, category: category.value }, open),
                      true,
                    ),
                  ),
                );
              open();
            }),
            ...['Enable', 'Disable', 'Protect', 'Unlock'].map((t, i) =>
              btn(t, () => review({ type: i < 2 ? 'toggle' : 'lock', ids, value: i % 2 === 0 })),
            ),
            btn('Clear selection', () => {
              chosen.clear();
              draw();
            }),
          ),
        );
    }
    function draw() {
      filtered = all.filter(
        (x) =>
          (!provider || x.provider === provider) &&
          (!filters.net || String(x.network_id) === filters.net) &&
          (!filters.category || x.data_type === filters.category) &&
          (!filters.flag ||
            {
              live: x.active,
              disabled: !x.active,
              draft: draft(x),
              loss: x.active && loss(x),
              risk: x.active && risk(x),
              missing: x.active && missing(x),
              alert: x.active && costProblem(x),
              lock: x.locked,
            }[filters.flag]) &&
          [
            x.name,
            x.volume,
            x.data_type,
            x.validity,
            x.id,
            x.data_plan,
            x.network_name,
            x.provider,
            brands[x.provider],
          ]
            .join(' ')
            .toLowerCase()
            .includes(filters.q.toLowerCase().trim()),
      );
      filtered.sort((x, y) =>
        ({
          name: () => String(x.name).localeCompare(String(y.name), 'en', { numeric: true }),
          cheap: () => x.user_price - y.user_price,
          expensive: () => y.user_price - x.user_price,
          margin: () => x.user_price - x.provider_price - y.user_price + y.provider_price,
          new: () => Number(y.id) - Number(x.id),
        })[filters.order](),
      );
      controls();
      list.replaceChildren();
      for (const x of filtered.slice(cursor * 25, cursor * 25 + 25)) {
        const title = div(
          '',
          check(x.name, chosen.has(x.id), (yes) => {
            if (yes) chosen.add(x.id);
            else chosen.delete(x.id);
            controls();
          }),
          small(`${x.network_name} · ${x.volume || '—'} · ${x.validity || '—'}`),
          small(`${brands[x.provider]} · ${x.data_type || '—'} · Code ${x.data_plan} · ID ${x.id}`),
          tools(
            badge(x.active ? 'Live' : draft(x) ? 'New · off' : 'Off', x.active ? 'pc-on' : ''),
            x.locked ? badge('Protected') : null,
            costProblem(x) ? badge('Check cost', 'pc-warn') : null,
          ),
          details(x),
        );
        list.append(
          div(
            'pc-item',
            title,
            div(
              '',
              small('Provider cost'),
              b(money(x.provider_price)),
              small('List ' + money(x.telecom_price)),
              small(off(x.telecom_price, x.provider_price)),
            ),
            ...Object.keys(tiers).map((k) => pricing(x, k)),
            tools(
              btn('Edit', () => editor(x)),
              btn(x.active ? 'Disable' : 'Enable', () =>
                review({ type: 'toggle', value: !x.active, ids: [x.id] }),
              ),
              btn('Copy', () => editor(x, true)),
            ),
          ),
        );
      }
      if (!filtered.length)
        list.append(
          div(
            'pc-empty',
            h('No matching plans'),
            p('Clear filters, add a plan or check the provider inbox.'),
          ),
        );
      list.append(
        pages(filtered.length, cursor, (n) => {
          cursor = n;
          draw();
          card.scrollIntoView({ block: 'start' });
        }),
      );
    }
    for (const [id, name] of Object.entries({ '': 'All providers', ...brands })) {
      const button = btn(`${name} · ${all.filter((x) => !id || x.provider === id).length}`, () => {
        provider = id;
        cursor = 0;
        chosen.clear();
        render();
      });
      button.setAttribute('aria-pressed', String(provider === id));
      tabs.append(button);
    }
    card.append(
      line(
        h(filters.flag === 'draft' ? 'New plans · awaiting activation' : 'Plan catalogue'),
        btn('Check provider prices', () => {
          page = 'Provider sync';
          render();
        }),
      ),
      filters.flag === 'draft'
        ? p(
            'Only new plans saved since this update appear here. Set your prices, select the plans you want, then choose Enable and review. Imported plans start at cost with no profit.',
          )
        : '',
      tabs,
      div(
        'pc-filters',
        label('Search', q),
        label('Network', net),
        label('Category', cat),
        label('Status', flag),
        label('Sort', order),
      ),
      actions,
      list,
    );
    view.append(card);
    draw();
  }
  function priceForm(container, existing = {}, bulkMode = false, getBase) {
    const entries = {};
    for (const [k, title] of Object.entries(tiers)) {
      const rule = existing.methods?.[k] || { mode: bulkMode ? 'keep' : 'fixed', value: existing[k] };
      const mode = select(bulkMode ? { keep: 'Leave unchanged', ...modes } : modes, rule.mode),
        value = input(rule.value, 'Value', 'number'),
        out = div('');
      entries[k] = { mode, value, out };
      container.append(div('pc-rule', label(title + ' pricing', mode), label('Value', value), out));
      mode.onchange = () => {
        value.value = '';
        update();
      };
      value.oninput = () => update();
    }
    function update() {
      const { tele, cost } = getBase?.() || {};
      for (const { mode, value, out } of Object.values(entries)) {
        const n = Number(value.value),
          m = mode.value;
        value.disabled = m === 'keep';
        const v =
          m === 'fixed'
            ? n
            : m === 'discount'
              ? tele * (1 - n / 100)
              : m === 'markup'
                ? cost * (1 + n / 100)
                : cost + n;
        const val = Math.round((v + 1e-9) * 100) / 100;
        out.replaceChildren(
          m === 'keep'
            ? small('Current rate')
            : !value.value || !(val > 0)
              ? small('Review before saving')
              : div(
                  '',
                  el('b', cost > val ? 'pc-neg' : 'pc-mark', money(val)),
                  cost > val
                    ? el('small', 'pc-neg', `Loss: ${money(cost - val)} per sale`)
                    : small(`${money(val - cost)} gross · ${off(tele, val)}`),
                ),
        );
      }
    }
    update();
    return {
      update,
      read() {
        const methods = {};
        for (const [k, { mode, value }] of Object.entries(entries))
          if (mode.value !== 'keep') {
            if (!value.value) throw Error('Enter a value for ' + tiers[k]);
            methods[k] = { mode: mode.value, value: value.value };
          }
        return methods;
      },
    };
  }
  function editor(old = {}, copy = false) {
    const editing = old.id && !copy;
    const vendor = select(brands, old.provider || provider || 'VTU 2'),
      network = select(nets, old.network_id || filters.net || 1),
      code = input(copy ? '' : old.data_plan, 'Provider plan ID'),
      name = input(old.name, 'MTN 1GB SME · 30 days'),
      type = input(old.data_type, 'SME, Gifting…'),
      size = input(old.volume, '1GB'),
      duration = input(old.validity, '30 days'),
      tele = input(old.telecom_price, 'Optional', 'number'),
      cost = input(old.provider_price, 'Required', 'number'),
      disc = input('', 'e.g. 5', 'number'),
      active = select({ 0: 'Disabled', 1: 'Live' }, editing && old.active ? 1 : 0),
      locked = select({ 0: 'Review updates', 1: 'Protect from sync' }, old.locked ? 1 : 0);
    if (!editing || draft(old)) {
      active.disabled = true;
      active.value = '0';
    }
    if (editing) vendor.disabled = network.disabled = code.disabled = true;
    const types = el('datalist');
    types.id = 'pcTypes';
    for (const v of new Set([
      'SME',
      'Gifting',
      'Corporate',
      ...state.rows.map((x) => x.data_type).filter(Boolean),
    ]))
      types.append(new Option(v, v));
    type.setAttribute('list', types.id);
    const body = div(
        '',
        types,
        div('pc-grid', label('Provider', vendor), label('Network', network), label('Vend code', code)),
        editing
          ? small(
              'Use Copy to change the provider, network or vend code without altering an existing purchase ID.',
            )
          : null,
        label('Customer-facing name', name),
        div(
          'pc-grid',
          label('Category / type', type),
          label('Bundle size (optional)', size),
          label('Validity', duration),
        ),
        h('Cost and selling prices'),
        div(
          'pc-grid',
          label('Telecom list ₦', tele),
          label('Provider cost ₦', cost),
          label('Provider discount %', disc),
        ),
      ),
      hint = p('');
    body.append(hint);
    const base = () => ({ tele: Number(tele.value), cost: Number(cost.value) }),
      pf = priceForm(body, old, false, base);
    function update(fromDiscount = false) {
      if (fromDiscount && tele.value && disc.value !== '') {
        if (Number(disc.value) >= 100 || Number(disc.value) < 0) {
          cost.value = '';
          hint.textContent = 'Use a discount from 0 to less than 100%.';
          pf.update();
          return;
        }
        cost.value = (Math.round(Number(tele.value) * (100 - Number(disc.value)) + 1e-8) / 100).toFixed(
          2,
        );
      } else if (!fromDiscount) {
        disc.value =
          tele.value && cost.value
            ? ((1 - Number(cost.value) / Number(tele.value)) * 100).toFixed(2)
            : '';
      }
      hint.textContent = `Provider: ${off(+tele.value, +cost.value)}. Gross profit excludes other fees.`;
      pf.update();
    }
    cost.oninput = () => update();
    tele.oninput = () => update();
    disc.oninput = () => update(true);
    update();
    body.append(
      div('pc-pair', label('Visibility', active), label('Provider sync', locked)),
      small(
        active.disabled
          ? 'Saved disabled. Use New plans → select → Enable after reviewing your prices.'
          : 'All three prices are saved. User and API rates feed the existing purchase services.',
      ),
      editing ? details(old) : null,
    );
    const open = () =>
      modal(
        editing ? 'Edit plan' : copy ? 'Copy plan' : 'Add plan',
        body,
        foot(
          btn(
            'Review plan',
            () =>
              review(
                {
                  type: 'edit',
                  plan: {
                    id: editing ? old.id : null,
                    provider: vendor.value,
                    network_id: network.value,
                    data_plan: code.value,
                    name: name.value,
                    data_type: type.value,
                    volume: size.value,
                    validity: duration.value,
                    telecom_price: tele.value,
                    provider_price: cost.value,
                    methods: pf.read(),
                    active: active.value === '1',
                    locked: locked.value === '1',
                  },
                },
                open,
              ),
            true,
          ),
        ),
      );
    open();
  }
  function bulk(ids) {
    const example = state.rows.find((x) => x.id === ids[0]),
      body = div(
        '',
        p(
          `Apply a rule to ${ids.length} selected plans. Example: ${example.name}. Every price is recalculated on the server.`,
        ),
      );
    const rules = priceForm(body, {}, true, () => ({
      tele: example.telecom_price,
      cost: example.provider_price,
    }));
    const open = () =>
      modal(
        'Bulk pricing',
        body,
        foot(
          btn(
            'Preview all changes',
            () => review({ type: 'bulk', ids, methods: rules.read() }, open),
            true,
          ),
        ),
      );
    open();
  }
  function download(rows) {
    if (!rows.length) throw Error('No plans to export.');
    const keys = [
      'id',
      'provider',
      'network_name',
      'data_plan',
      'name',
      'data_type',
      'volume',
      'validity',
      'telecom_price',
      'provider_price',
      ...Object.keys(tiers),
      'active',
      'locked',
    ];
    const esc = (v) =>
      '"' +
      String(v ?? '')
        .replace(/^([\s]*[=+@-])/g, "'$1")
        .replaceAll('"', '""') +
      '"';
    const blob = new Blob(
        [
          '\ufeff' +
            [keys.join(','), ...rows.map((x) => keys.map((k) => esc(x[k])).join(','))].join('\r\n'),
        ],
        { type: 'text/csv;charset=utf-8' },
      ),
      a = el('a');
    a.download = 'IA-Cafe-plans.csv';
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function review(op, back) {
    const version = state.version,
      { token, changes } = await api('/review', { op, version });
    let index = 0;
    const box = div('');
    const warnings = changes.filter((c) => c.after.active && costProblem(c.after)).length;
    function draw() {
      box.replaceChildren();
      for (const { before: x, after: y } of changes.slice(index * 15, index * 15 + 15)) {
        const row = div(
          'pc-change',
          line(b(y.name), badge(y.active ? 'Live' : 'Disabled', y.active ? 'pc-on' : '')),
          small(
            `${brands[y.provider]} · ${y.network_name} · ${y.data_plan} · ${y.data_type} · ${y.volume} · ${y.validity}`,
          ),
        );
        if (x)
          for (const [k, title] of Object.entries({
            name: 'Name',
            data_type: 'Type',
            volume: 'Size',
            validity: 'Validity',
            active: 'Live',
            locked: 'Protected',
            provider_status: 'Provider status',
          }))
            if (x[k] !== y[k]) row.append(small(`${title}: ${x[k] ?? '—'} → ${y[k] ?? '—'}`));
        row.append(
          small(
            `Telecom: ${x ? money(x.telecom_price) + ' → ' : ''}${money(y.telecom_price)} · Cost: ${x ? money(x.provider_price) + ' → ' : ''}${money(y.provider_price)}`,
          ),
        );
        const grid = div('pc-grid');
        for (const [k, title] of Object.entries(tiers)) {
          const r = y.methods?.[k];
          grid.append(
            div(
              '',
              small(title),
              b((x ? money(x[k]) + ' → ' : '') + money(y[k])),
              small(
                `${x ? money(x[k] != null && x.provider_price != null ? x[k] - x.provider_price : null) + ' → ' : ''}${money(y[k] != null && y.provider_price != null ? y[k] - y.provider_price : null)} gross`,
              ),
              small(off(y.telecom_price, y[k])),
              small(r ? `${modes[r.mode]} · ${r.value}` : 'Existing price'),
            ),
          );
        }
        row.append(grid, details(y));
        box.append(row);
      }
      box.append(
        pages(
          changes.length,
          index,
          (n) => {
            index = n;
            draw();
            dialog.scrollTop = 0;
          },
          15,
        ),
      );
    }
    draw();
    const note = div(
      'pc-note',
      `${changes.length} plan${changes.length === 1 ? '' : 's'} will change. A snapshot will be saved first.`,
    );
    const atCost = changes.filter(
      ({ before, after }) =>
        after.active &&
        !before?.active &&
        Object.keys(tiers).some((k) => after[k] === after.provider_price),
    ).length;
    if (atCost)
      note.append(
        el('p', 'pc-neg', `${atCost} plans being enabled have at least one zero-profit tier.`),
      );
    for (const { after: y } of changes.slice(0, 1))
      if (!y.active && draft(y))
        note.append(small('New plans stay disabled until you explicitly enable them.'));
    const confirm = btn(
      op.type === 'restore' ? 'Restore catalogue' : 'Apply changes',
      async () => {
        const result = await api('/apply', { op, version, token });
        dialog.close();
        const added = changes.filter((x) => !x.before).length;
        if (added) {
          page = 'Catalogue';
          filters = { q: '', net: '', category: '', flag: 'draft', order: 'new' };
          provider = '';
        }
        const saved = `${added ? added + ' new plans saved disabled. ' : ''}${result.count} plans updated. Undo from snapshot #${result.snapshot}.`;
        try {
          await load(saved);
        } catch {
          notice(saved + ' Refresh to see the new catalogue.', true);
        }
      },
      true,
    );
    modal(
      'Review changes',
      note,
      op.type === 'restore'
        ? p(
            'Restore the saved catalogue. Plans added later will be disabled, not deleted. Existing sales cannot be undone.',
          )
        : null,
      warnings
        ? div(
            'pc-warn pc-panel',
            `${warnings} live plans have a price alert. Compare each tier with the latest cost.`,
          )
        : null,
      box,
      foot(
        btn('Back', () => (back ? back() : dialog.close())),
        confirm,
      ),
    );
  }
  function history() {
    const list = panel(
      line(
        h('Saved snapshots'),
        btn(
          'Save snapshot',
          () => {
            const title = input('', 'Before weekend promotion');
            modal(
              'Save a snapshot',
              p('Saves all managed plans, selling prices, pricing methods and visibility.'),
              label('Snapshot name', title),
              foot(
                btn(
                  'Save snapshot',
                  async () => {
                    const x = await api('/snapshot', { version: state.version, label: title.value });
                    dialog.close();
                    await load('Snapshot #' + x.id + ' saved.');
                  },
                  true,
                ),
              ),
            );
          },
          true,
        ),
      ),
      p('The most recent 100 snapshots are shown. Every approved edit saves the previous catalogue.'),
    );
    if (!state.history.length)
      list.append(div('pc-empty', 'No snapshots yet. Save your starting catalogue here.'));
    for (const s of state.history)
      list.append(
        div(
          'pc-row',
          line(
            info(`#${s.id} · ${s.label}`, `${when(s.created_at)} · ${s.actor} · ${s.count} plans`),
            btn('Preview restore', () => review({ type: 'restore', id: s.id })),
          ),
        ),
      );
    view.append(list);
  }
  function csv(text) {
    const lines = [];
    let quoted = false,
      cell = '',
      row = [];
    text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n') + '\n';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = !quoted;
      } else if (!quoted && [',', '\n'].includes(ch)) {
        row.push(cell.trim());
        cell = '';
        if (ch === '\n') {
          if (row.some(Boolean)) lines.push(row);
          row = [];
        }
      } else cell += ch;
    }
    if (quoted || lines.length < 2) throw Error('Check the CSV format and header.');
    const keys = lines.shift().map((x) => x.toLowerCase());
    if (new Set(keys).size !== keys.length || !keys.includes('plan_id') || !keys.includes('network'))
      throw Error('Use the RBS template with network and plan_id.');
    return lines.map((cells, i) => {
      if (cells.length !== keys.length) throw Error('Column count differs at row ' + (i + 2));
      return Object.fromEntries(keys.map((k, j) => [k, cells[j]]));
    });
  }
  function importRbs() {
    const file = input('', '', 'file');
    file.accept = '.csv,.json,text/csv,application/json';
    const sample =
      'network,plan_id,name,volume,type,validity,provider_price,telecom_price,status\nMTN,101,MTN 1GB SME,1GB,SME,30 days,450,500,Active\n';
    const link = el('a', '', 'Download sample CSV');
    link.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(sample);
    link.download = 'RBS-template.csv';
    modal(
      'Import RBS prices',
      p('Use the real RBS plan IDs. Replace the example row. Nothing is published by uploading a file.'),
      link,
      label('CSV or JSON array · up to 1 MB', file),
      foot(
        btn(
          'Read file',
          async () => {
            const f = file.files[0];
            if (!f || f.size > 1048576) throw Error('Choose a file up to 1 MB.');
            const text = await f.text();
            const rows = /\.json$/i.test(f.name) ? JSON.parse(text) : csv(text);
            await fetchFeed('VTU 4', rows);
          },
          true,
        ),
      ),
    );
  }
  async function fetchFeed(id, rows) {
    notice('Fetching catalogue…');
    let result;
    try {
      result = await api('/fetch', { provider: id, rows });
    } catch (e) {
      if (!dialog.open) await load();
      throw e;
    }
    if (dialog.open) dialog.close();
    await load(result.count + ' provider plans fetched. Live prices are unchanged.');
    await offers(id);
  }
  async function offers(id) {
    feed = await api('/offers', { provider: id, version: state.version });
    pendingProvider = id;
    offerSelection.clear();
    offerStatus = offerQuery = '';
    offerPage = 0;
    render();
    $('pcOffers')?.scrollIntoView({ block: 'start' });
  }
  function sync() {
    view.append(
      line(h('Provider inbox'), badge('Approval required', 'pc-on')),
      p(
        '247API and 2FAST are checked about every five hours while the server runs. Offers expire in 24 hours. A missing plan is never disabled automatically.',
      ),
    );
    const grid = div('pc-grid');
    for (const f of state.feeds) {
      const id = f.provider,
        manual = id === 'VTU 4',
        get = btn(manual ? 'Import file' : 'Fetch now', () => (manual ? importRbs() : fetchFeed(id)));
      get.disabled = f.busy;
      const inspect = btn('Compare', () => offers(id), true);
      inspect.disabled = f.note !== 'Ready' || f.busy;
      grid.append(
        panel(
          line(h(brands[id]), badge(id)),
          small(
            manual
              ? 'Manual · file import'
              : id === 'VTU 2'
                ? 'Token · all networks'
                : 'MTN · Airtel · Glo',
          ),
          p(`${f.count} plans · ${when(f.fetched)}`),
          el(
            'small',
            f.note && f.note !== 'Ready' ? 'pc-neg' : 'pc-mark',
            f.busy ? 'Checking…' : f.note || 'No preview yet',
          ),
          f.report
            ? el(
                'details',
                '',
                el('summary', 'pc-neg', `${f.report.skipped} rows skipped · details`),
                ...f.report.examples.map((t) => small(t)),
              )
            : null,
          tools(get, inspect),
        ),
      );
    }
    view.append(grid);
    if (!feed) return;
    const card = panel(),
      list = div(''),
      actions = div(''),
      q = input(offerQuery, 'Name, network or code', 'search'),
      status = select(
        {
          '': 'All offers',
          ...Object.fromEntries([...new Set(feed.offers.map((x) => x.state))].map((x) => [x, x])),
        },
        offerStatus,
      );
    card.id = 'pcOffers';
    card.append(
      h(brands[pendingProvider] + ' · compare offers'),
      p(
        'Match by provider, network and vend code. New plans start disabled. Fixed prices stay fixed. Saved formulas use the updated cost or telecom price.',
      ),
      div('pc-pair', label('Search offers', q), label('Difference', status)),
      actions,
      list,
    );
    view.append(card);
    const oldById = new Map(state.rows.map((x) => [x.id, x]));
    let matches = [];
    const canSelect = (x) =>
      !['Duplicate', 'Locked', 'Code conflict'].includes(x.state) &&
      !(x.offer.provider_status === 'Inactive' && !x.previous);
    function controls() {
      const targets = matches.filter(canSelect),
        count = offerSelection.size;
      const reviewBtn = btn(
        'Review ' + count + ' selected',
        () => {
          if (count > 1000) throw Error('Review up to 1,000 offers at once.');
          const details = check(
            'Replace names, sizes, categories and validity on matched plans',
            false,
            (v) => (replace = v),
          );
          let replace = false,
            pause = false;
          const stopLoss = check(
            'Disable affected plans if a new cost exceeds a selling price',
            false,
            (v) => (pause = v),
          );
          const open = () =>
            modal(
              'Choose what to sync',
              p(
                'Only selected offers will be applied. New plans will be disabled at cost. An inactive provider offer disables its matched plan. Missing offers are untouched. Set prices in the catalogue before enabling new plans. If a cost rises above a selling price, approval is blocked unless you choose to disable those plans below.',
              ),
              details,
              stopLoss,
              foot(
                btn(
                  'Review prices',
                  () =>
                    review(
                      {
                        type: 'sync',
                        provider: pendingProvider,
                        feedVersion: feed.feedVersion,
                        keys: [...offerSelection],
                        details: replace,
                        pause,
                      },
                      open,
                    ),
                  true,
                ),
              ),
            );
          open();
        },
        true,
      );
      reviewBtn.disabled = !count;
      actions.replaceChildren(
        line(
          check(
            'Select eligible results',
            !!targets.length && targets.every((x) => offerSelection.has(x.key)),
            (yes) => {
              offerSelection = new Set(yes ? targets.map((x) => x.key) : []);
              draw();
            },
          ),
          tools(
            btn('Clear', () => {
              offerSelection.clear();
              draw();
            }),
            reviewBtn,
          ),
        ),
      );
    }
    function draw() {
      matches = feed.offers.filter(
        (x) =>
          (!offerStatus || x.state === offerStatus) &&
          [x.offer.name, x.offer.data_plan, x.offer.network_name, x.offer.data_type]
            .join(' ')
            .toLowerCase()
            .includes(offerQuery.trim().toLowerCase()),
      );
      controls();
      list.replaceChildren();
      for (const x of matches.slice(offerPage * 25, offerPage * 25 + 25)) {
        const o = x.offer,
          prior = oldById.get(x.previous),
          pick = check(o.name, offerSelection.has(x.key), (v) => {
            if (v) offerSelection.add(x.key);
            else offerSelection.delete(x.key);
            controls();
          });
        pick.firstChild.disabled = !canSelect(x);
        list.append(
          div(
            'pc-row',
            line(
              div(
                '',
                pick,
                small(
                  `${o.network_name} · ${o.data_plan} · ${o.volume} · ${o.validity} · ${o.data_type}`,
                ),
              ),
              badge(
                x.state,
                x.state === 'Code conflict' || x.state === 'Inactive' || x.state === 'Duplicate'
                  ? 'pc-warn'
                  : 'pc-on',
              ),
            ),
            line(
              info(
                'Cost',
                `${prior ? money(prior.provider_price) + ' → ' : ''}${money(o.provider_price)}`,
              ),
              info('Telecom', money(o.telecom_price ?? prior?.telecom_price)),
              info('Provider discount', off(o.telecom_price ?? prior?.telecom_price, o.provider_price)),
              info('Current user price', money(prior?.user_price)),
            ),
            x.state === 'Code conflict'
              ? el(
                  'small',
                  'pc-neg',
                  'This network and vend code already belong to another provider. Cannot import under the current database constraint.',
                )
              : null,
            prior && losses(prior, o.provider_price).length
              ? el(
                  'small',
                  'pc-neg',
                  'At current selling prices: ' + losses(prior, o.provider_price).join(' · '),
                )
              : null,
          ),
        );
      }
      if (!matches.length) list.append(div('pc-empty', 'No offers here.'));
      list.append(
        pages(matches.length, offerPage, (n) => {
          offerPage = n;
          draw();
          card.scrollIntoView({ block: 'start' });
        }),
      );
    }
    q.oninput = status.onchange = () => {
      offerQuery = q.value;
      offerStatus = status.value;
      offerPage = 0;
      offerSelection.clear();
      draw();
    };
    draw();
  }
  // Recheck supplier quotes while this admin page is visible, without changing any selections.
  let checking = false;
  setInterval(async () => {
    if (!state || document.hidden || busy || dialog.open || checking) return;
    checking = true;
    const current = state;
    try {
      const next = await api();
      if (state !== current || busy || dialog.open) return;
      if (next.version !== current.version) {
        notice('Catalogue changed. Refresh to see current prices and alerts.', true);
        return;
      }
      if (JSON.stringify(next.feeds) !== JSON.stringify(current.feeds)) {
        quotes = new Map((next.quotes || []).map((x) => [offerKey(x), x]));
        notify();
        notice('Provider status changed. Refresh for current offers and margins.');
      }
    } catch {
    } finally {
      checking = false;
    }
  }, 120000);
  $('pcAdd').onclick = () => go(() => editor());
  $('pcReload').onclick = () => go(() => load('Catalogue refreshed.'), $('pcReload'));
  go(async () => {
    try {
      await load();
    } catch (e) {
      view.replaceChildren(
        panel(h('Catalogue unavailable'), p('Check the installation, then choose Refresh.')),
      );
      throw e;
    }
  });
})();
