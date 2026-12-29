addEventListener('DOMContentLoaded', async () => {
  const { api, esc: e, dialog, date, money } = Hub,
    $ = (id) => document.getElementById(id),
    call = (route, b) => api(route, b, '/api/admin/hub'),
    tabs = [
      'Feature settings',
      'Notification centre',
      'Community & support',
      'KYC management',
      'Customer restrictions',
      'Order queue',
    ];
  let current = 0,
    info,
    people = [],
    chosen = new Set(),
    busy = false;
  const card = (t, h) => `<section class="hcard"><h2>${e(t)}</h2>${h}</section>`,
    button = (name, op, i = '') => `<button type="button" data-op="${op}" data-i="${i}">${e(name)}</button>`,
    field = (k, t, v = '', type = 'text') =>
      `<label>${t}<input type="${type}" name="${k}" value="${e(v)}"></label>`,
    pick = (k, t, opts, v) =>
      `<label>${t}<select name="${k}">${opts.map((a) => `<option ${v === a ? 'selected' : ''} value="${e(a)}">${e(a)}</option>`).join('')}</select></label>`,
    check = (k, label, on = false, v = 1) =>
      `<label><input type="checkbox" name="${k}" value="${e(v)}" ${on ? 'checked' : ''}>${e(label)}</label>`,
    list = (k, all, sel) => all.map((v) => check(k, v, sel?.includes(v), v)).join(''),
    fields = (h) => `<div class="hfields">${h}</div>`,
    form = (op, h, label = 'Save') =>
      `<form data-form="${op}">${h}${field('reason', 'Reason for audit · required')}<button class="hprimary">${label}</button></form>`,
    note = 'No records yet.';
  const search = () =>
    `<div class="htools"><input aria-label="Find customer" id="personQuery" placeholder="Name, UID, exact email or phone">${button('Find customer', 'find')}</div><div id="found"></div>`;
  function link(l = {}) {
    return form(
      'link',
      field('id', '', l.id, 'hidden') +
        field('label', 'Link label', l.label) +
        field('description', 'Description', l.description) +
        field('url', 'HTTPS address', l.url, 'url') +
        fields(
          pick('icon', 'Icon', ['whatsapp', 'telegram', 'support', 'group', 'link'], l.icon) +
            pick('audience', 'Visibility', ['public', 'customers', 'developers'], l.audience) +
            field('position', 'Order', l.position ?? 0, 'number'),
        ) +
        check('enabled', 'Published', l.enabled),
    );
  }
  function paint() {
    const x = info.settings;
    $('controlTabs').innerHTML = tabs
      .map((s, i) => `<button data-op="tab" data-i="${i}" aria-pressed="${current === i}">${s}</button>`)
      .join('');
    let out = '';
    if (current === 0)
      out = card(
        'Feature settings',
        form(
          'settings',
          `<p>Disabling a feature keeps its history. Paused checkout prevents new debits. Worker: ${info.worker ? 'configured' : 'off'}.</p>${list('features', info.features, x.features)}<h3>Languages</h3>${list('languages', info.languages, x.languages)}<p>English is the fallback. Publish translations only after review.</p>${fields(field('batchLimit', 'Batch recipients', x.batchLimit, 'number') + field('dailyLimit', '24-hour recipient limit', x.dailyLimit, 'number') + field('maxKobo', 'Per-order maximum · ₦', x.maxKobo / 100, 'number'))}<h3>Identity policy</h3>${fields(pick('kycMode', 'Sumsub mode', ['sandbox', 'live'], x.kycMode) + field('level', 'Exact hosted level', x.level) + field('tier', 'Minimum tier for automation (0–3)', x.tier, 'number') + field('cost', 'Estimated verification cost · ₦', x.cost / 100, 'number') + field('retention', 'Reference retention · days', x.retention, 'number'))}${check('authorized', 'I confirm authorization to use the live service.')}<p>Credentials stay in the deployment environment. ${Object.entries(
            info.auth,
          )
            .map(([k, v]) => k + ': ' + (v ? 'configured' : 'not configured'))
            .join(' · ')}</p>`,
        ),
      );
    if (current === 1)
      out = `<div class="hgrid">${card('New announcement', form('campaign', field('title', 'Title') + '<label>Message<textarea rows="4" name="body" required></textarea></label>' + fields(pick('kind', 'Type', ['information', 'important', 'maintenance', 'promotion', 'emergency']) + pick('frequency', 'Display', ['inbox', 'once', 'daily', 'acknowledge']) + pick('segment', 'Audience', ['selected', 'all', 'api', 'active', 'inactive', 'group']) + field('group', 'Group if applicable')) + search() + '<small id="selected">' + chosen.size + ' selected</small>' + fields(field('starts', 'Start · local time', '', 'datetime-local') + field('expires', 'Expiry · local time', '', 'datetime-local') + field('priority', 'Priority (0–100)', 0, 'number') + field('image', 'Local image /images/…') + field('action', 'Action label') + field('url', 'Action link')) + check('mail', 'Email · opted in') + check('push', 'Push · opted in') + check('sms', 'SMS · opted in') + check('confirm', 'I confirm the audience and display period.'), 'Publish'))}${card('Delivery history', info.campaigns.map((m, i) => `<article><h3>${e(m.title)}</h3>${e(m.segment)} · ${e(m.frequency)}<p>${date(m.starts)} – ${date(m.expires)}</p><small>${m.recipients} targeted · ${m.seen} opened · ${m.acknowledged} acknowledged · ${m.accepted} emails accepted · ${m.push_accepted} push accepted · ${m.sms_accepted} SMS accepted</small>${m.active ? button('Stop', 'stop', i) : 'Stopped'}</article>`).join('') || note)}</div>`;
    if (current === 2)
      out = `<div class="hpair">${card('Community & support settings', link())}${card('Official links', info.links.map((l, i) => `<article>${e(l.label)} · ${l.enabled ? e(l.audience) : 'Disabled'}<small>${e(l.url)}</small>${button('Edit', 'link', i)}${l.enabled ? '' : button('Delete', 'removeLink', i)}</article>`).join('') || note)}</div>`;
    if (current === 3)
      out =
        card(
          'Hosted verification',
          `<p>Only a signed live approval can unlock a tier. No identity document or biometric image is collected here. Costs are estimates, not invoices.</p>${['sandbox', 'live'].map((m) => `<article>${m} · ${info.providers[m] ? button('Test connection', 'levels', m) : 'Not configured'}</article>`).join('')}${info.usage.map((u) => `<p>${u.mode} · ${e(u.state)} · ${u.n} attempts · ${money(u.estimate)}</p>`).join('')}`,
        ) +
        card(
          'Verification history',
          info.kyc
            .map(
              (k, i) =>
                `<article><bdi>${e(k.uid)}</bdi> · ${e(k.state)} · ${e(k.mode)}<small>${date(k.created)} · ${e(k.level)}</small>${button('View reference', 'reference', i)}</article>`,
            )
            .join('') || note,
        );
    if (current === 4)
      out =
        card('Account restrictions', search()) +
        card(
          'Group restrictions',
          form(
            'group',
            field('group', 'Group name') +
              '<p>Choose all features to block for this group. Saving replaces its previous list.</p>' +
              list('blocked', info.features, []),
          ) +
            info.groups
              .map((g) => `<p>${e(g.name)}: ${e(g.blocked.join(', ') || 'No restrictions')}</p>`)
              .join(''),
        );
    if (current === 5)
      out =
        card(
          'Order queue',
          info.queue.map((r) => `<article>${e(r.kind)} · ${e(r.state)} · ${r.n}</article>`).join('') || note,
        ) +
        card(
          'Awaiting verification',
          info.pending
            .map(
              (p) =>
                `<article>${e(p.kind)} · ${date(p.updated)}<small translate="no">${e(p.reference)}</small></article>`,
            )
            .join('') || note,
        );
    $('hubPage').innerHTML = out;
  }
  async function guard(fn) {
    if (busy) return;
    busy = true;
    $('hubAlert').textContent = '';
    try {
      await fn();
    } catch (err) {
      const a = document.querySelector('dialog[open] .herror') || $('hubAlert');
      a.textContent = err.message;
      a.scrollIntoView({ block: 'nearest' });
    } finally {
      busy = false;
    }
  }
  async function load() {
    info = await call('/');
    paint();
  }
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-op]');
    if (!btn) return;
    const { op, i } = btn.dataset;
    guard(async () => {
      if (op === 'tab') {
        current = +i;
        await load();
      }
      if (op === 'link') dialog('Edit link', link(info.links[i]));
      if (op === 'stop' || op === 'reference' || op === 'removeLink') {
        const id =
          op === 'removeLink' ? info.links[i].id : op === 'stop' ? info.campaigns[i].id : info.kyc[i].id;
        dialog(op, form(op, field('id', '', id, 'hidden'), 'Continue'));
      }
      if (op === 'levels')
        dialog('Available levels', e((await call('/levels', { mode: i })).levels.join(', ')));
      if (op === 'find') {
        people = (await call('/people?q=' + encodeURIComponent($('personQuery').value))).people;
        $('found').innerHTML =
          people
            .map(
              (p, j) =>
                `<article>${e(p.full_name)} · <bdi>${e(p.uid)}</bdi>${button(current === 4 ? 'Manage' : chosen.has(p.uid) ? 'Remove' : 'Select', 'person', j)}</article>`,
            )
            .join('') || 'No matches.';
      }
      if (op === 'person') {
        const p = people[i];
        if (current === 1) {
          chosen[chosen.has(p.uid) ? 'delete' : 'add'](p.uid);
          $('selected').textContent = chosen.size + ' selected';
          btn.textContent = chosen.has(p.uid) ? 'Remove' : 'Select';
        } else
          dialog(
            'Account restrictions',
            form(
              'person',
              field('uid', '', p.uid, 'hidden') +
                field('group', 'Group', p.group_name || 'standard') +
                field('tier', 'Approved tier', p.tier, 'number') +
                '<p>Block features for this account:</p>' +
                list('blocked', info.features, p.blocked),
            ),
          );
      }
    });
  });
  document.addEventListener('submit', (ev) => {
    const op = ev.target.dataset.form;
    if (!op) return;
    ev.preventDefault();
    guard(async () => {
      const f = new FormData(ev.target),
        b = Object.fromEntries(f);
      for (const k of ['tier', 'batchLimit', 'dailyLimit', 'retention', 'priority', 'position'])
        if (k in b) b[k] = +b[k];
      for (const k of ['cost', 'maxKobo']) if (k in b) b[k] = Math.round(+b[k] * 100);
      for (const k of ['enabled', 'mail', 'push', 'sms', 'authorized', 'confirm']) b[k] = f.has(k);
      if (op === 'person' || op === 'group') b.blocked = f.getAll('blocked');
      if (op === 'settings')
        Object.assign(b, {
          features: f.getAll('features'),
          languages: f.getAll('languages'),
          revision: info.settings.revision,
        });
      if (op === 'campaign') {
        b.uids = [...chosen];
        b.starts = new Date(b.starts).toISOString();
        b.expires = new Date(b.expires).toISOString();
        if (!confirm('Publish to ' + b.segment + '?')) return;
      }
      const r = await call('/' + op, b);
      document.querySelector('dialog[open]')?.close();
      if (op === 'reference') return dialog('Provider reference', e(r.reference || 'Not available'));
      chosen.clear();
      await load();
      $('hubAlert').textContent = r.recipients
        ? `${r.recipients} recipients targeted.`
        : 'Saved successfully.';
    });
  });
  await guard(load);
});
