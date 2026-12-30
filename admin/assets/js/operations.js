'use strict';
const $ = (id) => document.getElementById(id),
  names = {
    overview: 'Overview',
    orders: 'Transactions',
    customers: 'Customers',
    rates: 'Service rates',
    team: 'Staff access',
    audit: 'Audit log',
  };
const text = (tag, value, cls) => {
  const e = document.createElement(tag);
  e.textContent = value;
  if (cls) e.className = cls;
  return e;
};
const money = (n) => Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
function button(label, action, cls) {
  const b = text('button', label, cls);
  b.type = 'button';
  b.onclick = action;
  return b;
}
async function api(route, body) {
  const r = await fetch('/api/admin/ops/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-IA-Console': '1' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (r.status === 401) {
    location.assign('/admin/logout');
    throw Error('Please sign in again.');
  }
  const result = await r.json();
  if (!r.ok) throw Error(result.message || 'Could not load data');
  return result;
}
function table(rows, edit, label = 'Edit') {
  if (!rows.length) return text('p', 'No matching records.', 'empty');
  const wrap = text('div', '', 'gridbox'),
    table = text('table', '');
  wrap.append(table);
  const keys = Object.keys(rows[0]);
  const header = table.createTHead().insertRow();
  for (const key of [...keys, ...(edit ? ['Action'] : [])])
    header.append(text('th', key.replaceAll('_', ' ')));
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const k of keys) {
      const v = row[k];
      let value = v ?? '—';
      if (v != null) {
        if (['created_at', 'oldest', 'latest', 'last_check', 'checked', 'ends'].includes(k))
          value = new Date(v).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' });
        else if (
          [
            'amount',
            'volume',
            'balance',
            'amount_charged',
            'discounts',
            'recorded_fees',
            'recorded_net',
            'matched_charges',
            'provider_cost',
            'commission',
            'contribution',
            'difference',
            'balance_after',
          ].includes(k)
        )
          value = money(v);
        else if (Array.isArray(v)) value = v.map((k) => names[k]).join(', ');
        else if (typeof v === 'object') value = JSON.stringify(v);
        else if (typeof v === 'boolean') value = v ? 'Yes' : 'No';
      }
      const cell = tr.insertCell();
      cell.dataset.label = k.replaceAll('_', ' ');
      cell.textContent = value;
      if (['outcome', 'status', 'setting'].includes(k) && typeof value === 'string') {
        const pill = text('span', value, 'ia-state');
        pill.dataset.kind =
          k === 'setting' ? (value === 'Blocked' ? 'failed' : 'pending') : IAState.tone(value);
        cell.replaceChildren(pill);
      }
    }
    if (edit) tr.insertCell().append(button(label, () => edit(row)));
  }
  return wrap;
}
function input(parent, label, name, type, value = '') {
  const l = text('label', label),
    i = document.createElement('input');
  i.type = type;
  i.name = name;
  if (type === 'checkbox') {
    i.checked = !!value;
    l.prepend(i);
  } else {
    i.value = value;
    l.append(i);
  }
  parent.append(l);
  return i;
}
function editor(row = {}) {
  const staff = current === 'team',
    f = $('change'),
    fields = $('fields');
  fields.replaceChildren();
  f.reset();
  $('error').textContent = '';
  $('caption').textContent = staff ? (row.email ? 'Edit staff access' : 'Add staff member') : 'Edit rate';
  if (staff) {
    const email = input(fields, 'Staff email', 'email', 'email', row.email);
    email.required = true;
    email.readOnly = !!row.email;
    const pass = input(
      fields,
      row.email ? 'New password (leave blank to keep)' : 'Initial password · at least 12 characters',
      'password',
      'password',
    );
    pass.autocomplete = 'new-password';
    pass.minLength = 12;
    pass.required = !row.email;
    fields.append(text('h3', 'Permissions'));
    for (const k of Object.keys(names).filter((k) => k !== 'team'))
      input(
        fields,
        k === 'rates' ? 'View and change service rates' : `View ${names[k].toLowerCase()}`,
        k,
        'checkbox',
        row.permissions?.includes(k),
      );
    input(fields, 'Account enabled', 'active', 'checkbox', row.active ?? true);
  } else {
    fields.append(text('p', row.service + ' · ' + row.channel + ' · ' + row.scope));
    const v = input(fields, `New value (${row.unit})`, 'value', 'number', row.value);
    v.required = true;
    v.min = 0;
    v.max = row.unit === '%' ? 99.99 : 1000000;
    v.step = '0.01';
  }
  $('cancel').onclick = () => $('editor').close();
  $('editor').showModal();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = new FormData(f),
      payload = { reason: d.get('reason'), revision: row.revision || 0 };
    if (staff)
      Object.assign(payload, {
        email: d.get('email'),
        password: d.get('password'),
        active: d.has('active'),
        permissions: Object.keys(names).filter((k) => d.has(k)),
      });
    else Object.assign(payload, { key: row.key, value: d.get('value') });
    $('save').disabled = true;
    try {
      await api(current, payload);
      $('editor').close();
      f.reset();
      await openTab(current);
      $('notice').textContent = 'Change saved and recorded.';
    } catch (err) {
      $('error').textContent = err.message;
    } finally {
      $('save').disabled = false;
    }
  };
}
let current,
  seq = 0;
const panels = {
  business: 'Owner settings',
  health: 'Checkout health',
  review: 'Needs review',
  giveaways: 'Giveaways',
  switches: 'Availability',
  finance: 'Financial report',
  api: 'API orders',
  usage: 'API requests',
  deliveries: 'Webhook log',
  social: 'Social orders',
};
async function inspect(row, customer = false) {
  const dialog = $('inspect'),
    content = $('details');
  content.textContent = 'Loading…';
  $('detailHeading').textContent = customer ? 'Customer profile' : 'Transaction detail';
  if (!dialog.open) dialog.showModal();
  const task = crypto.randomUUID();
  content.dataset.task = task;
  try {
    const result = await api(customer ? 'customer?uid=' + encodeURIComponent(row.uid) : 'order?id=' + row.id);
    if (content.dataset.task !== task) return;
    const details = customer ? result.profile : result[0];
    content.replaceChildren(
      table(
        Object.entries(details).map(([field, value]) => ({
          field: field.replaceAll('_', ' '),
          value: value ?? '—',
        })),
      ),
    );
    if (customer && result.orders)
      content.append(
        text('h3', 'Last ten transactions'),
        table(result.orders, (r) => inspect(r), 'View'),
      );
    if (!customer)
      content.append(
        text('p', 'Confirm the provider outcome independently before resolving a pending transaction.'),
      );
    if (isOwner && !customer) {
      if (/^(processing|pending|processing-api)$/i.test(details.status)) {
        const { order } = await api('decision?id=' + details.id);
        if (content.dataset.task !== task) return;
        if (order) decision(content, order, false);
        else
          content.append(
            text(
              'p',
              'No manual settlement here. Only matched, debited airtime, Budget Data or TV orders at least 10 minutes old qualify. Use the service-specific review for other orders.',
            ),
          );
      }
      await reviewForm(content, task, details.id);
    }
  } catch (e) {
    if (content.dataset.task === task) content.append(text('p', e.message));
  }
}
let isOwner = false;
async function reviewForm(content, task, id) {
  const watch = await api('delivery?id=' + encodeURIComponent(id));
  if (content.dataset.task !== task) return;
  if (watch.reference) {
    content.append(
      text('h3', 'Provider confirmation'),
      table([
        {
          reference: watch.reference,
          state: watch.state,
          checks: watch.checks,
          checked: watch.checked || 'Not checked',
          note: watch.note || '—',
        },
      ]),
    );
  }
  if (watch.canCheck) {
    const msg = text('p', 'This checks history only. It does not send another order.');
    const b = button(
      'Check provider status',
      async () => {
        b.disabled = true;
        msg.textContent = 'Checking…';
        try {
          const result = await api('delivery', { id });
          if (content.dataset.task === task) {
            await inspect({ id });
            await openTab(current);
          }
        } catch (e) {
          msg.textContent = e.message;
          b.disabled = false;
        }
      },
      'primary',
    );
    content.append(b, msg);
  }
  if (watch.timeline.length) content.append(text('h3', 'Activity'), table(watch.timeline));
  const row = await api('reconcile?id=' + encodeURIComponent(id));
  if (content.dataset.task !== task || !row.modes.length) return;
  const form = text('form', ''),
    stage = text('select', ''),
    label = text('label', 'Review stage');
  label.append(stage);
  form.append(label);
  for (const opt of row.modes) stage.add(new Option(opt, opt));
  stage.value = row.modes.includes(row.stage) ? row.stage : row.modes[0];
  const ref = input(form, 'Case or statement reference', 'evidence', 'text', row.evidence || '');
  ref.required = true;
  ref.maxLength = 100;
  const fields = text('div', '');
  form.append(fields);
  const cost = input(fields, 'Supplier cost (₦)', 'provider_cost', 'number', row.provider_cost ?? ''),
    commission = input(
      fields,
      'Additional commission, excluding discounts (₦)',
      'commission',
      'number',
      row.commission ?? '0',
    );
  for (const i of [cost, commission]) {
    i.min = '0';
    i.step = '0.01';
    i.required = true;
  }
  stage.onchange = () => {
    fields.hidden = stage.value !== 'matched';
    cost.disabled = commission.disabled = fields.hidden;
  };
  stage.onchange();
  const reason = input(form, 'Review reason (no PINs or private details)', 'reason', 'text');
  reason.required = true;
  reason.minLength = 6;
  reason.maxLength = 300;
  const note = text('p', ''),
    send = text('button', 'Save review', 'primary');
  form.append(note, send);
  content.append(
    text('h3', 'Reconciliation'),
    text('p', 'Records statement evidence only. This does not refund, fulfil or change the wallet.'),
    form,
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    send.disabled = true;
    try {
      const result = await api('reconcile', {
        id,
        stage: stage.value,
        status: row.status,
        amount_charged: row.amount_charged,
        request_id: row.request_id,
        revision: row.revision,
        ...Object.fromEntries(new FormData(form)),
      });
      row.revision = result.revision;
      reason.value = '';
      note.textContent = 'Review saved. Refresh the report to see changes.';
    } catch (err) {
      note.textContent = err.message;
    } finally {
      send.disabled = false;
    }
  };
}
function toggleService(row) {
  const d = $('inspect'),
    body = $('details'),
    form = text('form', '');
  $('detailHeading').textContent = (row.enabled ? 'Pause ' : 'Resume ') + row.service;
  const reason = input(form, 'Reason', 'reason', 'text');
  reason.required = true;
  reason.minLength = 6;
  reason.maxLength = 300;
  const save = text('button', 'Confirm change', 'primary'),
    note = text('p', '');
  form.append(note, save);
  body.replaceChildren(form);
  d.showModal();
  form.onsubmit = async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      await api('switches', { ...row, enabled: !row.enabled, reason: reason.value });
      d.close();
      await openTab('switches');
    } catch (e) {
      note.textContent = e.message;
      save.disabled = false;
    }
  };
}
function downloadLedger(rows, days, name = 'ledger') {
  if (!rows.length) {
    $('notice').textContent = 'No ledger totals for this period.';
    return;
  }
  const cell = (v) => {
    const raw = String(v ?? '');
    const safe = /^\s*[=+@-]/.test(raw) && !/^[-+]?\d+(?:\.\d+)?$/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const keys = Object.keys(rows[0]),
    lines = [keys, ...rows.map((r) => keys.map((k) => r[k]))]
      .map((line) => line.map(cell).join(','))
      .join('\r\n');
  const link = document.createElement('a');
  link.download = `ia-${name}-${days}d.csv`;
  link.href = URL.createObjectURL(new Blob([lines], { type: 'text/csv;charset=utf-8' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
async function openTab(key) {
  current = key;
  const n = ++seq,
    view = $('view'),
    actions = $('actions');
  view.replaceChildren();
  actions.replaceChildren();
  $('title').textContent = names[key] || panels[key];
  $('notice').textContent = 'Loading…';
  window.activeOpsTab = key;
  window.dispatchEvent(new Event('ia:section'));
  try {
    if (key === 'business') {
      const b = await api('business');
      if (n === seq) business(view, b);
    } else if (key === 'health') {
      const h = await api('health');
      if (n !== seq) return;
      actions.append(
        button('Refresh', () => openTab('health')),
        button('Availability', () => (location.hash = 'switches'), 'primary'),
      );
      const blocked = h.routes.filter((r) => r.setting === 'Blocked');
      view.append(
        Atlas.note(
          blocked.length
            ? `${blocked.length} routes have a configuration hold. Check these before accepting payments.`
            : 'No configuration holds found in the listed routes. This is not a live supplier test.',
          blocked.length ? 'warning' : 'info',
        ),
      );
      for (const [title, info, rows] of [
        ['Checkout prerequisites', 'Checks settings, not credentials or provider balances.', h.routes],
        [
          'Checkout signals · 24 hours',
          'HTTP signals do not prove a debit. Check order and wallet history. Early developer holds may precede authentication.',
          h.declines,
        ],
        ['Outstanding airtime', 'These are history checks. Do not place another order.', h.checks],
        [
          'Open conversions · oldest 100',
          'Provider reference only. Check delivery before any wallet adjustment. Do not repeat the transfer.',
          h.conversions,
        ],
        [
          'Ledger outcomes · 24 hours',
          'Includes debits and credits. Check individual orders in Transactions.',
          h.history,
        ],
      ]) {
        const block = text('section', '', 'ia-block');
        block.append(text('h2', title), text('p', info), table(rows));
        view.append(block);
      }
    } else if (key === 'giveaways') {
      const records = await api(key);
      if (n !== seq) return;
      view.append(
        text('p', 'Latest 100 giveaways. Checking means delivery is unconfirmed. Do not resend a prize.'),
        table(records, prizes, 'Review prizes'),
      );
      actions.append(button('Refresh', () => openTab(key)));
    } else if (key === 'switches') {
      const [rows, readiness] = await Promise.all([api(key), api('readiness')]);
      if (n !== seq) return;
      view.append(
        text(
          'p',
          'Pause new orders without blocking callbacks, history or refunds. Enabled does not guarantee a connected provider.',
        ),
        text('h2', 'Server controls'),
        table(readiness),
        text('h2', 'Service switches'),
        table(rows, toggleService, 'Change'),
      );
    } else if (key === 'finance') {
      const output = text('div', '');
      view.append(
        text(
          'p',
          'Recorded charges and referral payments are not net revenue. Provider costs and reversals must be reconciled separately.',
        ),
        output,
      );
      let version = 0;
      async function period(days) {
        const task = ++version;
        output.textContent = 'Loading…';
        try {
          const report = await api('finance?days=' + days);
          if (task !== version) return;
          output.replaceChildren(
            text('h2', `Ledger · last ${days} days`),
            table(report.rows),
            text('h2', 'Matched purchases'),
            text(
              'p',
              'Contribution = matched charges − supplier cost + additional commission. Excludes unmatched orders, overhead and taxes. A dash means no matched figures.',
            ),
            table(report.margins),
            button('Download matched totals', () => downloadLedger(report.margins, days, 'matched')),
            text('h2', 'Referral ledger'),
            table(report.rewards),
            text('h2', 'Provider activity'),
            table(report.performance),
            text('h2', 'Balance checks'),
            text(
              'p',
              'Up to 50 differences between current wallets and their latest recorded ending balances in this period. Refunds and missing ledger entries can explain a difference. Investigate before taking action.',
            ),
            table(report.gaps, (row) => inspect(row), 'View'),
            button('Download ledger totals', () => downloadLedger(report.rows, days)),
          );
        } catch (e) {
          output.textContent = e.message;
        }
      }
      for (const days of [1, 7, 30, 90]) actions.append(button(days + 'd', () => period(days)));
      await period(7);
    } else if (key === 'overview') {
      const [summary, activity] = await Promise.all([api('overview'), api('activity')]);
      if (n !== seq) return;
      if (isOwner) {
        actions.append(button('Checkout health', () => (location.hash = 'health'), 'primary'));
        try {
          const alerts = await api('alerts');
          if (n !== seq) return;
          if (alerts.length) {
            const box = text('section', '', 'plot');
            box.append(text('h2', 'Needs attention'));
            for (const a of alerts) {
              const link = button(a.title + ' · ' + a.count, () => {
                if (a.action === 'plans') location.assign('/admin/plan-centre');
                else location.hash = a.action;
              });
              box.append(link);
            }
            view.append(box);
          }
        } catch {
          if (n === seq) view.append(text('p', 'Alert checks unavailable. Review worker and database logs.'));
        }
      }
      if (n !== seq) return;
      if (isOwner) actions.append(button('Owner settings', () => (location.hash = 'business'), 'primary'));
      overview(view, summary, activity);
      actions.append(button('Refresh', () => openTab('overview')));
    } else if (key === 'team' || key === 'rates') {
      const rows = await api(key);
      if (n !== seq) return;
      if (key === 'team') {
        actions.append(button('＋ Add staff', () => editor(), 'primary'));
        view.append(
          text(
            'p',
            'Staff sign in at /admin. Only the owner can manage access. Changes end previous staff access.',
          ),
        );
        view.append(table(rows, editor));
      } else {
        view.append(
          text(
            'p',
            'Airtime, electricity and ePIN percentages are discounts. Conversion and transfer rates are charges. Flat conversion fees apply below the threshold.',
          ),
        );
        const formatted = rows.map(({ key, value, unit, revision }) => {
          const [service, channel, ...scope] = key.split('.');
          const entry = {
            service,
            channel: channel === 'api' ? 'API' : channel === 'web' ? 'Retail' : channel,
            scope: scope.join(' · ') || 'All',
            value,
            unit,
          };
          Object.defineProperties(entry, { key: { value: key }, revision: { value: revision } });
          return entry;
        });
        view.append(table(formatted, editor));
      }
    } else {
      const f = text('form', '', 'filters'),
        output = text('div', '');
      view.append(f, output);
      input(
        f,
        key === 'audit'
          ? 'Actor or subject'
          : key === 'orders'
            ? 'ID, reference, UID or phone'
            : key === 'customers'
              ? 'Name, email, UID or phone'
              : 'UID or exact filter',
        'q',
        'search',
      );
      if (key === 'customers') {
        const select = document.createElement('select');
        select.name = 'state';
        select.setAttribute('aria-label', 'Account state');
        for (const [v, t] of [
          ['', 'All accounts'],
          ['open', 'Unlocked'],
          ['locked', 'Locked'],
        ])
          select.add(new Option(t, v));
        f.append(select);
      }
      if (key === 'orders') {
        const state = text('select', '');
        state.name = 'status';
        state.setAttribute('aria-label', 'Status');
        state.add(new Option('All statuses', ''));
        for (const key of Object.keys(IAState.groups)) state.add(new Option(IAState.label(key), key));
        f.append(state);
        for (const k of ['service', 'network', 'from', 'to'])
          input(f, k, k, ['from', 'to'].includes(k) ? 'date' : 'text');
      }
      if (location.hash.slice(1).split('?')[0] === key)
        for (const [k, v] of new URLSearchParams(location.hash.split('?')[1] || ''))
          if (f.elements.namedItem(k)) f.elements.namedItem(k).value = v;
      const submit = text('button', 'Search', 'primary');
      f.append(submit);
      let call = 0;
      async function page(p) {
        const id = ++call;
        output.replaceChildren(text('p', 'Loading…'));
        try {
          const params = new URLSearchParams(new FormData(f));
          params.set('page', p);
          const result = await api(key + '?' + params);
          if (id !== call) return;
          const controls = text('div', '', 'bar');
          const back = button('Previous', () => page(p - 1)),
            next = button('Next', () => page(p + 1));
          back.disabled = !p;
          next.disabled = !result.more;
          controls.append(back, text('span', `Page ${p + 1}`), next);
          output.replaceChildren(
            table(
              result.rows,
              ['customers', 'orders', 'review'].includes(key) ? (r) => inspect(r, key === 'customers') : null,
              'View',
            ),
            controls,
          );
        } catch (err) {
          output.replaceChildren(text('p', err.message));
        }
      }
      f.onsubmit = (e) => {
        e.preventDefault();
        page(0);
      };
      await page(0);
    }
    if (n === seq) $('notice').textContent = '';
  } catch (err) {
    if (n === seq) $('notice').textContent = err.message;
  }
}
const glyphs = {
  overview:
    '<svg aria-hidden="true" class="lucide lucide-layout-dashboard" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect width="7" height="9" x="3" y="3" rx="1" /> <rect width="7" height="5" x="14" y="3" rx="1" /> <rect width="7" height="9" x="14" y="12" rx="1" /> <rect width="7" height="5" x="3" y="16" rx="1" /> </svg>',
  orders:
    '<svg aria-hidden="true" class="lucide lucide-receipt-text" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13 16H8" /> <path d="M14 8H8" /> <path d="M16 12H8" /> <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" /> </svg>',
  customers:
    '<svg aria-hidden="true" class="lucide lucide-users-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 21a8 8 0 0 0-16 0" /> <circle cx="10" cy="8" r="5" /> <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" /> </svg>',
  rates:
    '<svg aria-hidden="true" class="lucide lucide-sliders-horizontal" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M10 5H3" /> <path d="M12 19H3" /> <path d="M14 3v4" /> <path d="M16 17v4" /> <path d="M21 12h-9" /> <path d="M21 19h-5" /> <path d="M21 5h-7" /> <path d="M8 10v4" /> <path d="M8 12H3" /> </svg>',
  team: '<svg aria-hidden="true" class="lucide lucide-shield-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /> <path d="m9 12 2 2 4-4" /> </svg>',
  audit:
    '<svg aria-hidden="true" class="lucide lucide-notebook-tabs" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M2 6h4" /> <path d="M2 10h4" /> <path d="M2 14h4" /> <path d="M2 18h4" /> <rect width="16" height="20" x="4" y="2" rx="2" /> <path d="M15 2v20" /> <path d="M15 7h5" /> <path d="M15 12h5" /> <path d="M15 17h5" /> </svg>',
  switches:
    '<svg aria-hidden="true" class="lucide lucide-toggle-right" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="15" cy="12" r="3" /> <rect width="20" height="14" x="2" y="5" rx="7" /> </svg>',
  finance:
    '<svg aria-hidden="true" class="lucide lucide-chart-column" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M3 3v16a2 2 0 0 0 2 2h16" /> <path d="M18 17V9" /> <path d="M13 17V5" /> <path d="M8 17v-3" /> </svg>',
  review:
    '<svg aria-hidden="true" class="lucide lucide-clock-3" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="M12 6v6h4" /> </svg>',
  api: '<svg aria-hidden="true" class="lucide lucide-code-xml" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="m18 16 4-4-4-4" /> <path d="m6 8-4 4 4 4" /> <path d="m14.5 4-5 16" /> </svg>',
  usage:
    '<svg aria-hidden="true" class="lucide lucide-activity" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" /> </svg>',
  deliveries:
    '<svg aria-hidden="true" class="lucide lucide-webhook" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" /> <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" /> <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" /> </svg>',
  social:
    '<svg aria-hidden="true" class="lucide lucide-rocket" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /> <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" /> <path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" /> <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" /> </svg>',
  wallet:
    '<svg aria-hidden="true" class="lucide lucide-wallet" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /> <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /> </svg>',
  success:
    '<svg aria-hidden="true" class="lucide lucide-circle-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="m16 9-5.5 5.5L8 12" /> </svg>',
  failed:
    '<svg aria-hidden="true" class="lucide lucide-circle-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="m15 9-6 6" /> <path d="m9 9 6 6" /> </svg>',
  pending:
    '<svg aria-hidden="true" class="lucide lucide-clock-3" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="M12 6v6h4" /> </svg>',
  returned:
    '<svg aria-hidden="true" class="lucide lucide-undo-2" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M9 14 4 9l5-5" /> <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11" /> </svg>',
  volume:
    '<svg aria-hidden="true" class="lucide lucide-arrow-left-right" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M8 3 4 7l4 4" /> <path d="M4 7h16" /> <path d="m16 21 4-4-4-4" /> <path d="M20 17H4" /> </svg>',
};
function overview(view, summary, activity) {
  const ledger = summary.ledger || {};
  const section = (name, cls) => {
    const node = text('section', '', cls);
    if (name) node.append(text('h2', name));
    return node;
  };
  const cards = section('', 'ops-kpis');
  const fmt = (n) => Number(n || 0).toLocaleString('en-NG');
  for (const [symbol, label, val, hint] of [
    ['wallet', 'Wallet liabilities', money(summary.liabilities), 'Customer balances'],
    ['customers', 'Customers', fmt(summary.users), fmt(summary.active_month) + ' active in 30 days'],
    ['orders', 'Transactions', fmt(ledger.orders), fmt(ledger.successful) + ' successful'],
    ['pending', 'Needs review', fmt(ledger.pending), 'Pending or under review'],
  ]) {
    const card = section('', 'kpi');
    const h = text('div', label);
    h.insertAdjacentHTML('afterbegin', glyphs[symbol]);
    card.append(h, text('strong', val), text('small', hint));
    cards.append(card);
  }
  const charts = section('', 'visuals'),
    counts = section('Service activity', 'plot'),
    mix = section('Transaction status', 'plot');
  const totals = {};
  for (const row of activity) {
    const key = row.type || 'Other';
    totals[key] = (totals[key] || 0) + Number(row.orders);
  }
  const series = Object.entries(totals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  counts.append(text('p', 'Orders by service · last 24 hours'));
  for (const [key, count] of series) {
    const row = text('div', '', 'plot-row');
    const bar = document.createElement('progress');
    bar.max = Math.max(series[0][1], 1);
    bar.value = count;
    bar.setAttribute('aria-label', key);
    row.append(text('span', key.replaceAll('_', ' ')), bar, text('b', fmt(count)));
    counts.append(row);
  }
  if (!series.length) counts.append(text('p', 'No activity in this period.'));
  const states = [
    ['successful', 'Successful'],
    ['pending', 'Pending'],
    ['returned', 'Reversed'],
    ['failed', 'Failed'],
  ];
  let offset = 0;
  const total = Number(ledger.orders) || 0;
  const body = section('', 'chart-body'),
    legend = section('', 'legend');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  const circle = (name, n, start) => {
    const el = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [attr, v] of Object.entries({
      cx: 60,
      cy: 60,
      r: 48,
      pathLength: 100,
      class: name,
      'stroke-dasharray': `${n} ${100 - n}`,
      'stroke-dashoffset': -start,
    }))
      el.setAttribute(attr, v);
    svg.append(el);
  };
  circle('base', 100, 0);
  for (const [key, name] of states) {
    const n = Number(ledger[key]) || 0;
    const pct = total ? Math.min(100 - offset, (100 * n) / total) : 0;
    circle(key, pct, offset);
    offset += pct;
    const row = text('div', name, key);
    row.append(text('b', fmt(n)));
    legend.append(row);
  }
  const rest = total - states.reduce((a, [k]) => a + Number(ledger[k] || 0), 0);
  if (rest > 0) {
    const row = text('div', 'Other', 'base');
    row.append(text('b', fmt(rest)));
    legend.append(row);
  }
  const ring = section('', 'donut');
  const label = text(
    'strong',
    total ? ((100 * Number(ledger.successful || 0)) / total).toFixed(1) + '%' : '—',
  );
  label.append(text('small', 'Success'));
  ring.append(svg, label);
  body.append(ring, legend);
  mix.append(text('p', 'All recorded orders'), body);
  charts.append(counts, mix);
  const note = text(
    'p',
    `${fmt(summary.unlocked)} unlocked accounts · ${fmt(summary.api_orders)} API orders · ${money(ledger.volume || 0)} recorded volume (not revenue)`,
    'ops-note',
  );
  view.append(cards, charts, text('h2', 'Ledger activity · last 24 hours'), table(activity), note);
}

api('me')
  .then((me) => {
    isOwner = me.owner;
    $('account').textContent = `${me.owner ? 'Owner' : 'Staff'} · ${me.email}`;
    const tabs = Object.keys(names).filter((k) => me.owner || me.permissions.includes(k));
    if (me.owner) tabs.push(...Object.keys(panels));
    else if (me.permissions.includes('orders')) tabs.push('review');
    window.opsAccess = { owner: me.owner, tabs };
    window.dispatchEvent(new CustomEvent('ia:access', { detail: window.opsAccess }));
    const show = () => {
      const hash = location.hash.slice(1).split('?')[0];
      openTab(tabs.includes(hash) ? hash : tabs[0]);
    };
    window.addEventListener('hashchange', show);
    show();
  })
  .catch((err) => {
    window.opsAccess = { owner: false, tabs: [] };
    window.dispatchEvent(new CustomEvent('ia:access', { detail: window.opsAccess }));
    $('title').textContent = 'Console unavailable';
    $('notice').textContent = err.message;
  });
function business(view, b) {
  const box = text('section', '', 'owner-tools'),
    links = text('div', '', 'owner-links');
  box.append(
    text('h2', 'Owner controls'),
    text('p', 'Manage operations here. Provider keys and production checkout holds stay on the server.'),
    links,
  );
  for (const [name, href] of [
    ['Pending payments', '#review'],
    ['Service switches', '#switches'],
    ['Prices & fees', '#rates'],
    ['Budget Data', '/admin/plan-centre'],
    ['Giveaway prizes', '#giveaways'],
    ['Customer accounts', '/admin/user'],
    ['Staff permissions', '#team'],
    ['Maintenance', '/admin/maintenance'],
    ['Audit history', '#audit'],
  ]) {
    const a = text('a', name + ' →');
    a.href = href;
    links.append(a);
  }
  const form = text('form', '', 'owner-form');
  box.append(form);
  view.append(box);
  form.append(
    text('h2', 'Public information'),
    text(
      'p',
      'Support messages go to the email below. The terms note supplements the existing terms; it does not replace customer consent.',
    ),
  );
  for (const [k, label, limit] of [
    ['brand', 'Business name', 48],
    ['address', 'Support email', 180],
    ['whatsapp', 'WhatsApp · international digits', 15],
    ['telegram', 'Telegram · no @', 32],
    ['hours', 'Support hours', 100],
    ['notice', 'Customer announcement', 220],
    ['terms', 'Additional terms notice', 1600],
  ]) {
    let i;
    if (limit > 150 && k !== 'address') {
      const l = text('label', label);
      i = text('textarea', '');
      i.name = k;
      i.rows = 3;
      i.value = b[k];
      l.append(i);
      form.append(l);
    } else i = input(form, label, k, k === 'address' ? 'email' : 'text', b[k]);
    i.required = !['notice', 'terms', 'hours'].includes(k);
    i.maxLength = limit;
  }
  form.append(
    text('h2', 'New giveaways'),
    text('p', 'Existing funded prizes continue. These limits cannot override a server hold.'),
  );
  const hosting = input(form, 'Allow new giveaways', 'hosting', 'checkbox', b.hosting);
  for (const [k, label, max] of [
    ['slots', 'Maximum winners', 100],
    ['budget', 'Maximum total (₦)', 1000000],
  ]) {
    const i = input(form, label, k, 'number', b[k]);
    i.required = true;
    i.min = 1;
    i.max = max;
  }
  const why = input(form, 'Reason for change', 'reason', 'text');
  why.required = true;
  why.minLength = 6;
  const btn = text('button', 'Publish settings', 'primary'),
    note = text('p', '');
  note.setAttribute('role', 'status');
  form.append(btn, note);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    btn.disabled = true;
    try {
      b = await api('business', {
        ...data,
        hosting: hosting.checked,
        budget: +data.budget,
        slots: +data.slots,
        revision: b.revision,
      });
      why.value = '';
      note.textContent = 'Published. Changes recorded in the audit log.';
    } catch (e) {
      note.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  };
}
function decision(content, o, gift) {
  const form = text('form', '', 'owner-form'),
    note = text('p', '');
  form.append(
    text('h3', gift ? 'Resolve prize' : 'Resolve pending debit'),
    text('p', `${money(o.amount)} · ${o.reference}`),
    text(
      'p',
      gift
        ? 'A confirmed failure releases the reserved slot to the host when the giveaway closes. No new prize will be sent.'
        : 'Approval confirms delivery without another charge. Refund returns the original wallet debit. Neither action contacts the provider.',
    ),
  );
  const label = text('label', 'Confirmed outcome'),
    choice = text('select', '');
  choice.required = true;
  choice.name = 'decision';
  choice.append(
    new Option('Choose outcome', ''),
    new Option('Approve · delivered', 'approve'),
    new Option(gift ? 'Failed · return to host' : 'Refund · confirmed failure', 'refund'),
  );
  label.append(choice);
  form.append(label);
  for (const [k, t] of [
    ['reference', 'Retype the provider reference'],
    ['evidence', 'Unique provider receipt or case ID'],
    ['reason', 'Reason · no private details'],
  ]) {
    const i = input(form, t, k, 'text');
    i.required = true;
    i.minLength = 6;
    i.maxLength = 100;
  }
  const confirm = input(form, 'I checked the provider statement and original debit.', 'confirm', 'checkbox');
  confirm.required = true;
  const review = text('button', 'Review decision', 'primary');
  form.append(review, note);
  content.append(form);
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = { ...o, ...Object.fromEntries(new FormData(form)), confirm: confirm.checked };
    if (data.reference !== o.reference) {
      note.textContent = 'Reference does not match.';
      return;
    }
    const snapshot = Array.from(form.elements);
    snapshot.forEach((i) => (i.disabled = true));
    const final = text('div', '', 'owner-final');
    const save = button(
        data.decision === 'approve' ? 'Confirm delivery' : 'Confirm return',
        async () => {
          save.disabled = cancel.disabled = true;
          try {
            const x = await api(gift ? 'prizes' : 'decision', data);
            content.replaceChildren(
              text('h3', 'Decision recorded'),
              text('p', `${o.reference} · ${x.status} · ${money(o.amount)}`),
              button('Close and refresh', () => {
                $('inspect').close();
                openTab(current);
              }),
            );
          } catch (err) {
            note.textContent = err.message + ' Reopen the record and check its status.';
          }
        },
        'primary',
      ),
      cancel = button('Go back', () => {
        snapshot.forEach((i) => (i.disabled = false));
        final.remove();
      });
    final.append(
      text(
        'strong',
        `${data.decision === 'approve' ? 'Delivered' : 'Failed'} · ${money(o.amount)} · ${data.evidence}`,
      ),
      save,
      cancel,
    );
    form.append(final);
    save.focus();
  };
}
async function prizes(row) {
  const d = $('inspect'),
    body = $('details'),
    task = crypto.randomUUID();
  body.dataset.task = task;
  body.textContent = 'Loading…';
  $('detailHeading').textContent = 'Giveaway ' + row.code;
  d.showModal();
  try {
    const rows = await api('prizes?code=' + encodeURIComponent(row.code));
    if (body.dataset.task !== task) return;
    body.replaceChildren(
      text('p', 'Latest 100 entries, unresolved first. Confirm only after checking provider records.'),
      table(
        rows,
        (r) => {
          if (r.eligible) {
            body.replaceChildren();
            decision(body, { ...r, code: row.code }, true);
          } else body.prepend(text('p', 'Only unconfirmed prizes older than ten minutes can be resolved.'));
        },
        'Review',
      ),
    );
  } catch (e) {
    if (body.dataset.task === task) body.textContent = e.message;
  }
}
