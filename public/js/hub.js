addEventListener('DOMContentLoaded', async () => {
  'use strict';
  const { api, dialog, access, message, ready, esc: e, money, date, number } = window.Hub,
    $ = (s) => document.querySelector(s),
    page = $('#hubPage'),
    path = location.pathname.slice(1);
  let context,
    busy = false,
    plans = [],
    items = [],
    kind = 'airtime',
    poll,
    edit;
  const names = {
    bulk: 'Bulk transactions',
    schedules: 'Scheduled transactions',
    inbox: 'Notifications',
    verification: 'Verification',
    access: 'Account access',
    community: 'Community',
  };
  const button = (label, op, v = '', primary = false) =>
      `<button type="button" data-do="${op}" data-v="${e(v)}" ${primary ? 'class="hprimary"' : ''}>${e(label)}</button>`,
    row = (a, b) => `<div class="hrow"><div>${a}</div><div>${b}</div></div>`,
    card = (title, html) => `<section class="hcard"><h2>${e(title)}</h2>${html}</section>`,
    tools = (s) => `<div class="htools">${s}</div>`,
    fields = (s) => `<div class="hfields">${s}</div>`,
    input = (name, t, type = 'text', v = '', opt = 'required') =>
      `<label>${e(t)}<input type="${type}" name="${name}" value="${e(v)}" ${opt}></label>`,
    select = (name, title, opts, v) =>
      `<label>${e(title)}<select name="${name}">${Object.entries(opts)
        .map(([k, s]) => `<option value="${e(k)}" ${String(v) === k ? 'selected' : ''}>${e(s)}</option>`)
        .join('')}</select></label>`,
    empty = (s) => `<p class="hmuted">${e(s)}</p>`,
    data = (f) => Object.fromEntries(new FormData(f));
  const post = (url, b, key = crypto.randomUUID()) => api(url, b, '/api/hub', key),
    nets = { mtn: 'MTN', airtel: 'Airtel', glo: 'Glo', '9mobile': '9mobile' },
    ids = { mtn: 1, glo: 2, '9mobile': 3, airtel: 4 };
  const intro = {
    bulk: 'Review every recipient and the exact wallet debit before sending.',
    schedules: 'Set a time, check the price and decide what happens if funds run low.',
    verification: 'Your identity checks and account tier in one place.',
    access: 'Manage how you sign in and the language of your account.',
    inbox: 'Official notices, service updates and announcements.',
    community: 'Find the right place for help, conversation and developer support.',
  };
  const hero = () =>
    `<div class="hhero hrow"><div><small>IA CAFÉ   /   ${context.signed ? 'MY ACCOUNT' : 'HELP DESK'}</small><h1>${names[path]}</h1><p>${intro[path]}</p></div><svg viewBox="0 0 120 92" fill="none" aria-hidden="true"><g stroke="#8bd4b7" stroke-width="1.5"><path d="M10 46 60 9l50 37-50 37z"/><path d="M10 46h100M60 9v74" stroke-dasharray="3 4"/><circle cx="60" cy="46" r="25" fill="#195f51"/><path d="m49 46 8 8 15-17" stroke="#c5ffa0" stroke-width="4" stroke-linecap="round"/><circle cx="10" cy="46" r="6" fill="#c5ffa0"/><circle cx="110" cy="46" r="6" fill="#c5ffa0"/><circle cx="60" cy="9" r="6" fill="#0a463d"/><circle cx="60" cy="83" r="6" fill="#0a463d"/></g></svg></div>`;
  async function guard(fn) {
    if (busy) return;
    busy = true;
    $('#hubAlert').textContent = '';
    try {
      await fn();
    } catch (err) {
      const target = $('dialog[open] .herror') || $('#hubAlert');
      target.textContent = err.message;
      target.scrollIntoView({ block: 'nearest' });
    } finally {
      busy = false;
    }
  }
  function entry(q = {}) {
    return fields(
      select('network', 'Network', nets, q.network) +
        input('phone', 'Phone number', 'tel', q.phone || '', 'required placeholder="080…"') +
        (kind === 'airtime'
          ? input('amount', 'Amount · ₦', 'number', q.amount || '', 'min="50" max="50000" required')
          : '<div id="hcategory"></div><div id="hplan"></div>'),
    );
  }
  function drawPlans(q = {}) {
    if (kind !== 'data') return;
    const f = $('#entry');
    function showCat() {
      const a = plans.filter((p) => p.network_id == ids[f.network.value]);
      $('#hcategory').innerHTML = select(
        'category',
        'Category',
        Object.fromEntries(a.map((p) => [p.data_type, p.data_type])),
        q.category,
      );
      const show = () => {
        $('#hplan').innerHTML =
          select(
            'plan',
            'Plan',
            Object.fromEntries(
              a
                .filter((p) => p.data_type === f.category.value)
                .map((p) => [p.data_plan, p.name + ' · ' + money(Math.round(p.user_price * 100))]),
            ),
            q.plan,
          ) + (!a.length ? '<small>No approved plans for this network.</small>' : '');
      };
      f.category.onchange = show;
      show();
    }
    f.network.onchange = showCat;
    showCat();
  }
  const entryData = (d) =>
    kind === 'data'
      ? { network: d.network, phone: d.phone, plan: Number(d.plan) }
      : { network: d.network, phone: d.phone, amount: Number(d.amount) };
  function renderItems(errors = []) {
    $('#hitems').innerHTML =
      items
        .map(
          (r, i) =>
            `<article>${row(`<bdi>${e(r.phone)}</bdi> <small>${e(r.network)} · ${kind === 'data' ? '#' + e(r.plan) : money(r.amount * 100)}</small>`, tools(button('Edit', 'edit', i) + button('Remove', 'remove', i)))}${errors[i]?.error ? `<div class="herror">${e(errors[i].error)}</div>` : ''}</article>`,
        )
        .join('') || empty('Add recipients above or import a CSV file.');
    $('#hcount').textContent = number(items.length) + ' / ' + context.limit;
    $('#reviewOrder').disabled = !items.length;
  }
  function importList(raw) {
    const lines = raw.trim().split(/\r?\n/);
    if (/^network,/i.test(lines[0])) lines.shift();
    if (lines.length + items.length > context.limit) throw Error('Batch too large.');
    const arr = lines.map((line) => {
      const a = line.split(',').map((s) => s.trim().replace(/^"(.*)"$/, '$1'));
      if (a.length !== 3) throw Error('Use three comma-separated fields per line.');
      return entryData({ network: a[0].toLowerCase(), phone: a[1], amount: a[2], plan: a[2] });
    });
    items.push(...arr);
    renderItems();
  }
  function bulk() {
    const field = kind === 'data' ? 'plan' : 'amount',
      sample = `network,phone,${field}\nmtn,080XXXXXXXX,${kind === 'data' ? 'PLAN_ID' : 500}\n`;
    return `<div class="hgrid"><div>${card('Recipients', `<form id="entry">${entry()}<div class="htools"><button class="hprimary">Add recipient</button><b id="hcount"></b></div></form><details><summary>Paste recipients or import CSV</summary><a download="bulk-${kind}.csv" href="data:text/csv;charset=utf-8,${encodeURIComponent(sample)}">Download CSV template</a><label>One per line · network,phone,${field}<textarea rows="4" dir="ltr" id="hpaste" placeholder="${e(sample)}"></textarea></label><input type="file" accept=".csv,text/csv" id="hfile">${button('Add rows', 'paste')}</details><div id="hitems"></div><button class="hprimary" id="reviewOrder" data-do="review">Review order</button>`)}</div><aside>${card('How it works', '<span class="hstep">01 · Review</span><p>Correct invalid entries before confirming. Duplicate numbers are blocked.</p><span class="hstep">02 · Confirm</span><p>One confirmation reserves the total from your wallet. Each recipient has a separate reference.</p><span class="hstep">03 · Track</span><p>Processing happens in the background. Never resend a pending order.</p>')}${card('History', '<div id="batches"></div>')}</aside></div>`;
  }
  async function showReport(ref) {
    clearTimeout(poll);
    const r = await api('/bulk/' + ref);
    let d = $('dialog[open] #hbReport');
    if (!d) d = dialog('Order progress', '<div id="hbReport"></div>').querySelector('#hbReport');
    d.innerHTML =
      `<bdi>${e(ref)}</bdi><p>${r.processed} of ${r.count} processed · ${r.counts.pending_verification} awaiting verification</p><progress max="${r.count}" value="${r.processed}"></progress>` +
      r.items
        .map(
          (x) =>
            `<article><bdi>${e(x.phone)}</bdi> · ${money(x.charge)}<p>${e(x.state)} · ${e(x.reason)}</p><small translate="no">${e(x.reference)}</small></article>`,
        )
        .join('') +
      button('Refresh', 'report', ref);
    if (r.state === 'processing')
      poll = setTimeout(() => {
        if ($('dialog[open] #hbReport')) showReport(ref).catch(() => {});
      }, 5000);
  }
  function confirmOrder(r, schedule) {
    const q = schedule ? r.review : null,
      rows = q ? [q.recipient] : r.items;
    const total = q ? q.recipient.charge : r.total;
    const d = dialog(
      schedule ? 'Confirm schedule' : 'Review order',
      `<p>${rows.length} recipients · ${rows.length} valid · 0 invalid</p>${rows.map((i) => `<div class="hentry">${row(`<bdi>${e(i.phone)}</bdi><small>${e(i.network)} · ${e(i.name || 'Airtime ₦' + i.amount)}</small>`, money(i.charge))}</div>`).join('')}${row('Service cost', money(total))}${row('Fees', money(0))}${row('<b>Wallet debit' + (q ? ' per run' : '') + '</b>', `<b class="hbig">${money(total)}</b>`)}<p>${q ? `${date(q.due, q.timezone)} · ${e(q.timezone)} · ${e(q.frequency)} · up to ${q.count} executions. Funds checked on each run. ${e(q.funding)} on insufficient funds.` : 'Queued after confirmation. Failed deliveries remain under review until confirmed.'}</p><form>${input('pin', 'Transaction PIN', 'password', '', 'required minlength="4" maxlength="4" inputmode="numeric" autocomplete="off"')}<button class="hprimary">${q ? 'Confirm schedule' : 'Confirm purchase'}</button></form>`,
    );
    const key = crypto.randomUUID();
    d.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault();
      guard(async () => {
        const pin = ev.target.pin.value;
        ev.target.pin.value = '';
        if (q) {
          await post(
            schedule.url,
            { ...schedule.payload, confirmation: r.confirmation, confirm: true, pin },
            key,
          );
          d.close();
          edit = null;
          await render();
        } else {
          await post('/bulk/' + r.batch + '/confirm', { pin, confirm: true, total }, key);
          d.close();
          items = [];
          await render();
          await showReport(r.batch);
        }
      });
    };
  }
  let schedules = [];
  let monthShift = 0;
  function calendar() {
    const lang = document.documentElement.lang;
    const now = new Date(Date.now() + 3600000);
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthShift, 1));
    const label = (opt) => new Intl.DateTimeFormat(lang, { timeZone: 'UTC', ...opt }).format(first);
    const end = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    const key = (d) => d.toISOString().slice(0, 10);
    const runs = schedules
      .filter((s) => s.state === 'active')
      .map((s) => ({ ...s, day: key(new Date(Date.parse(s.next_run) + 3600000)) }))
      .filter((s) => s.day.slice(0, 7) === key(first).slice(0, 7))
      .sort((a, b) => Date.parse(a.next_run) - Date.parse(b.next_run));
    return `<div id="runCalendar">${row(button('‹', 'prevMonth'), label({ month: 'long', year: 'numeric' }) + button('›', 'nextMonth'))}<small>Next active runs · Africa/Lagos</small><div class="hcal">${Array.from({ length: 7 }, (_, i) => `<b>${new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(2025, 5, 1 + i))}</b>`).join('')}${'<span></span>'.repeat(first.getUTCDay())}${Array.from({ length: end.getUTCDate() }, (_, i) => `<span class="${runs.some((s) => +s.day.slice(-2) === i + 1) ? 'due' : ''}">${number(i + 1)}</span>`).join('')}</div>${runs.map((s) => `<p>${date(s.next_run)} · <bdi>${e(s.recipient.phone)}</bdi></p>`).join('')}</div>`;
  }
  function schedulePage() {
    const s = edit || {};
    return `<div class="hgrid"><div>${card(s.id ? 'Edit schedule' : 'New schedule', `<form id="entry">${entry(s.recipient)}${fields(input('start', 'First execution', 'datetime-local') + input('timezone', 'Time zone', 'text', s.tz || 'Africa/Lagos') + select('frequency', 'Repeat', { once: 'Once', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }, s.frequency) + input('interval', 'Every N periods', 'number', s.every_n || 1, 'min="1" max="365" required') + input('count', 'Maximum runs', 'number', s.remaining || 1, 'min="1" max="365" required') + input('end', 'End date · optional', 'datetime-local', '', '') + select('funding', 'If funds are low', { pause: 'Notify and pause', skip: 'Notify and skip' }, s.behaviour) + select('notify', 'In-app notifications', { after: 'After', before: 'Before', both: 'Before and after', none: 'Only exceptions' }, s.notify))}<p>Charged from your available wallet at execution. Price changes stop the purchase.</p><button class="hprimary">Review schedule</button>${s.id ? button('Cancel', 'stopEdit') : ''}</form>`)}</div><aside>${card('My schedules', `${calendar()}${schedules.length} total · ${schedules.filter((s) => s.state === 'active').length} active · ${schedules.filter((s) => s.state === 'paused').length} paused · ${schedules.filter((s) => s.state === 'completed').length} completed · ${schedules.reduce((n, s) => n + s.failures, 0)} failed runs` + (schedules.map((s, i) => `<article><span class="hstep">${e(s.state)}</span><h3><bdi>${e(s.recipient.phone)}</bdi></h3>${money(s.recipient.charge)} · ${e(s.frequency)}<small>Next: ${['paused', 'active'].includes(s.state) ? date(s.next_run, s.tz) : '—'}<br>Previous: ${date(s.previous, s.tz)}<br>${e(s.tz)} · ${s.runs} runs · ${s.failures} failed · ${['active', 'paused'].includes(s.state) ? s.remaining : 0} remaining</small>${tools(button('History', 'runs', i) + (['active', 'paused'].includes(s.state) ? button('Edit', 'editSchedule', i) + button(s.state === 'active' ? 'Pause' : 'Resume', s.state === 'active' ? 'pause' : 'resume', i) + button('Cancel', 'cancel', i) : ''))}</article>`).join('') || empty('No schedules yet.')))}</aside></div>`;
  }
  async function render() {
    const mode = path === 'bulk' ? 'bulk' : 'scheduled';
    if (['bulk', 'schedules'].includes(path)) {
      if (kind === 'data') {
        const r = await fetch('/api/247/plans');
        const payload = await r.json();
        if (!r.ok || !payload.success) throw Error('Could not load plans.');
        plans = payload.data.filter((p) => ['VTU 2', 'VTU 3'].includes(p.provider));
      }
      if (path === 'schedules') schedules = (await api('/schedules')).schedules;
      const enabled = context.features.includes(mode + '-' + kind);
      page.innerHTML =
        hero() +
        tools(
          ['airtime', 'data']
            .map(
              (k) =>
                `<button data-do="kind" data-v="${k}" aria-pressed="${k === kind}">${path === 'bulk' ? 'Bulk ' + k : k === 'data' ? 'Data' : 'Airtime'}</button>`,
            )
            .join(''),
        ) +
        (!enabled ? empty('New orders are paused. Your history remains available.') : '') +
        (path === 'bulk' ? bulk() : schedulePage());
      drawPlans(edit?.recipient);
      const f = $('#entry');
      if (path === 'bulk') {
        renderItems();
        f.onsubmit = (ev) => {
          ev.preventDefault();
          if (edit == null && items.length >= context.limit) return;
          const r = entryData(data(f));
          if (edit != null) items[edit] = r;
          else items.push(r);
          edit = null;
          f.phone.value = '';
          f.querySelector('button').textContent = 'Add recipient';
          renderItems();
        };
        $('#batches').innerHTML =
          (await api('/bulk')).batches
            .map(
              (b) =>
                `<article>${date(b.created)}<p>${b.successful}/${b.count} successful · ${money(b.total)}</p>${button('View results', 'report', b.id)}</article>`,
            )
            .join('') || empty('No confirmed orders.');
        if (!enabled) $('#reviewOrder').disabled = true;
      } else {
        f.onsubmit = (ev) => {
          ev.preventDefault();
          guard(async () => {
            const v = data(f),
              payload = {
                kind,
                recipient: entryData(v),
                start: v.start,
                end: v.end,
                timezone: v.timezone,
                frequency: v.frequency,
                interval: +v.interval,
                count: +v.count,
                funding: v.funding,
                notify: v.notify,
                revision: edit?.revision,
              };
            const url = edit ? '/schedules/' + edit.id + '/update' : '/schedules';
            confirmOrder(await post(url, payload), { url, payload });
          });
        };
      }
      if (!enabled) f.querySelector('button').disabled = true;
      return;
    }
    if (path === 'community')
      page.innerHTML =
        hero() +
        `<div class="hpair">${context.links.map((l) => card(l.label, `<p>${e(l.description)}</p><a class="hbtn" href="${e(l.url)}" rel="noopener noreferrer" target="_blank">${e(l.icon)} ↗</a>`)).join('') || empty('No community links published yet.')}${card('Need help?', '<p>Never share a password, OTP or wallet PIN in a group.</p><a href="/support">Support</a>')}</div>`;
    if (path === 'inbox')
      page.innerHTML =
        hero() +
        card(
          'Notifications',
          context.inbox
            .map(
              (m, i) =>
                `<article>${row(`<b>${e(m.title)}</b><small>${date(m.starts)} · ${m.ack ? 'Acknowledged' : m.kind}</small>`, button('Read', 'read', i))}</article>`,
            )
            .join('') || empty('No current announcements.'),
        );
    if (path === 'access') {
      page.innerHTML =
        hero() +
        card(
          'Linked sign-in methods',
          `<p>Email and password${context.linked.map((l) => ' · ' + e(l)).join('')}</p><p>Confirm your password before linking or disconnecting a sign-in method. SMS verifies phone ownership, not network identity.</p><div class="htools" id="authOptions"></div><a href="/profile">Profile</a>`,
        );
      access(context, $('#authOptions'), 'link');
      const available = ['mail', 'push', 'sms'].filter((k) => context.features.includes(k));
      if (available.length)
        page.insertAdjacentHTML(
          'beforeend',
          card(
            'Notification preferences',
            available
              .map(
                (k) =>
                  `<label><input type="checkbox" id="opt-${k}" ${context.channels.includes(k) ? 'checked' : ''}>${k.toUpperCase()}</label>`,
              )
              .join('') +
              '<p>Optional campaign notices. SMS requires a verified phone. Push requires a subscribed device.</p>' +
              button('Save', 'preferences'),
          ),
        );
    }
    if (path === 'verification') {
      const k = await api('/kyc'),
        current = k.attempts.find((a) => a.mode === k.mode);
      page.innerHTML =
        hero() +
        `<div class="hpair">${card('Tier ' + k.tier, `<span class="hstep">${e(k.mode)} · ${e(current?.state || 'Not started')}</span><p>Follow the secure verification provider’s instructions. Do not upload documents to chat. ${k.mode === 'sandbox' ? 'Testing only. Do not submit real identity data. Sandbox results cannot unlock payments.' : ''}</p>` + (k.available && (!current || current.retry || current.state === 'pending') ? `<label><input type="checkbox" id="consent">I agree to continue to Sumsub for verification.</label>${button(current?.state === 'pending' ? 'Continue' : 'Start verification', 'kyc', '', 'go')}` : empty(k.available ? 'No action available. Contact support for a review.' : 'Verification is not configured.')))}${card('History', k.attempts.map((a) => `<article>${date(a.created)} · ${e(a.mode)} · ${e(a.state)}</article>`).join('') || empty('No attempts.'))}</div>`;
    }
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-do]');
    if (!b) return;
    const { do: op, v } = b.dataset;
    guard(async () => {
      const s = schedules[v];
      if (['nextMonth', 'prevMonth'].includes(op)) {
        monthShift += op === 'nextMonth' ? 1 : -1;
        $('#runCalendar').outerHTML = calendar();
        return;
      }
      if (op === 'kind') {
        if (items.length && !confirm('Clear current recipients?')) return;
        items = [];
        edit = null;
        kind = v;
        return render();
      }
      if (op === 'paste') {
        const f = $('#hfile').files[0];
        if (f?.size > 100000) throw Error('Maximum file size: 100 KB.');
        importList(f ? await f.text() : $('#hpaste').value);
        $('#hfile').value = $('#hpaste').value = '';
      }
      if (op === 'remove') {
        items.splice(+v, 1);
        edit = null;
        return render();
      }
      if (op === 'edit') {
        edit = +v;
        const f = $('#entry'),
          q = items[edit];
        f.network.value = q.network;
        f.phone.value = q.phone;
        if (kind === 'data') drawPlans(q);
        else f.amount.value = q.amount;
        f.querySelector('button').textContent = 'Save';
        f.phone.focus();
      }
      if (op === 'review') {
        const r = await post('/bulk/preview', { kind, recipients: items });
        if (r.invalid) {
          renderItems(r.items);
          throw Error(`${r.invalid} invalid · ${r.valid} valid. Correct or remove invalid recipients.`);
        }
        confirmOrder(r);
      }
      if (op === 'report') return showReport(v);
      if (op === 'editSchedule' || op === 'stopEdit') {
        edit = s || null;
        if (s) kind = s.kind;
        await render();
        $('#entry').scrollIntoView();
      }
      if (op === 'runs') {
        const r = await api('/schedules/' + s.id + '/history');
        dialog(
          'History',
          r.executions
            .map(
              (x) =>
                `<article>${date(x.occurrence, s.tz)} · ${e(x.state)}<p>${e(x.reason)}</p><small translate="no">${e(x.reference)}</small></article>`,
            )
            .join('') || empty('No executions.'),
        );
      }
      if (['resume', 'pause', 'cancel'].includes(op)) {
        const d = dialog(
          op,
          `<form><p>${e(s.recipient.phone)} · ${e(s.frequency)}. Already queued purchases are not cancelled.</p>${op === 'resume' ? input('pin', 'Transaction PIN', 'password') : ''}<button class="hprimary">Confirm</button></form>`,
        );
        d.querySelector('form').onsubmit = (ev) => {
          ev.preventDefault();
          guard(async () => {
            await post('/schedules/' + s.id + '/' + op, { revision: s.revision, ...data(ev.target) });
            d.close();
            edit = null;
            await render();
          });
        };
      }
      if (op === 'preferences') {
        const r = await api(
          '/preferences',
          Object.fromEntries(['mail', 'push', 'sms'].map((k) => [k, !!$('#opt-' + k)?.checked])),
        );
        context.channels = r.channels;
        $('#hubAlert').textContent = 'Preferences saved.';
      }
      if (op === 'read') message(context.inbox[v]);
      if (op === 'kyc') {
        const r = await api('/kyc', { consent: $('#consent').checked });
        location.assign(r.url);
      }
    });
  });
  await guard(async () => {
    context = await ready;
    $('#hubNav').innerHTML = Object.entries(names)
      .filter(([k]) => context.signed || k === 'community')
      .map(([k, n]) => `<a href="/${k}" ${k === path ? 'aria-current="page"' : ''}>${n}</a>`)
      .join('');
    await render();
    $('#hubNav [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  });
});
