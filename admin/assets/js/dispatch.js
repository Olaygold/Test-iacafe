(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    dialog = $('box'),
    keys = ['verify', 'settle', 'refunds', 'enabled'],
    date = (v) =>
      v
        ? new Date(v).toLocaleString('en-GB', {
            timeZone: 'Africa/Lagos',
            dateStyle: 'medium',
            timeStyle: 'short',
          })
        : '—';
  let snapshot = [],
    pane = 'queue',
    page = 0,
    config,
    action,
    seq = 0,
    busy = false;
  function el(tag, t, c) {
    const n = document.createElement(tag);
    if (t != null) n.textContent = t;
    if (c) n.className = c;
    return n;
  }
  function box(c, ...kids) {
    const b = el('div', null, c);
    b.append(...kids);
    return b;
  }
  const btn = (t, f, c) => {
    const b = el('button', t, c);
    b.onclick = f;
    return b;
  };
  function news(t, bad = false) {
    $('news').className = bad ? 'error' : '';
    $('news').textContent = t;
  }
  async function api(data) {
    const params = new URLSearchParams({ page, q: $('search').value, state: $('status').value });
    const r = await fetch('/api/admin/transaction-centre' + (data ? '' : '?' + params), {
      method: data ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-IA-Batch': '1', Accept: 'application/json' },
      body: JSON.stringify(data),
    });
    const v = await r.json();
    if (!v.success) throw Error(v.msg || 'Sign in as administrator.');
    return v;
  }
  function ask(body, title, text, manual = false) {
    action = body;
    $('summary').replaceChildren(el('h2', title), el('div', text, 'd-note'));
    $('manual').hidden = !manual;
    $('alert').textContent = '';
    $('confirmRef').value = $('proof').value = '';
    dialog.showModal();
  }
  async function act(body) {
    if (busy) return;
    busy = true;
    $('approve').disabled = true;
    try {
      const r = await api(body);
      dialog.close();
      news(r.queued != null ? `${r.queued} queued. Recently checked items may need 15 seconds.` : 'Saved.');
      await load(true);
    } catch (e) {
      if (dialog.open) $('alert').textContent = e.message;
      else news(e.message, true);
    } finally {
      busy = false;
      $('approve').disabled = false;
    }
  }
  $('back').onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  $('confirmForm').onsubmit = (e) => {
    e.preventDefault();
    act({ ...action, confirm: $('confirmRef').value.trim(), proof: $('proof').value.trim() });
  };
  async function load(reset = false) {
    const n = ++seq;
    try {
      const a = await api();
      if (n !== seq) return;
      snapshot = a.rows;
      const cfg = a.config,
        live = cfg.heartbeat && Date.now() - new Date(cfg.heartbeat) < 100000;
      $('pulse').textContent =
        `${live ? 'Worker online' : 'Check worker'} · ${cfg.enabled ? 'Sends on' : 'Sends paused'} · ${cfg.verify ? 'Checking history' : 'Checks paused'} · ${date(cfg.heartbeat)} WAT`;
      const totals = Object.fromEntries(a.totals.map((x) => [x.state, x.n]));
      $('metrics').replaceChildren(
        ...[
          ['Scheduled', totals.scheduled],
          ['Delivered · 24h', totals.delivered],
          ['Refunded · 24h', totals.refunded],
          ['Needs review', a.attention],
        ].map(([t, v]) => {
          const s = el('section');
          s.append(el('small', t), el('strong', v || 0));
          return s;
        }),
      );
      $('rows').replaceChildren();
      if (!a.rows.length) $('rows').append(el('p', 'No matching checks.'));
      for (const x of a.rows) {
        const commands = box('d-line');
        if (['matched', 'review', 'pending', 'waiting'].includes(x.state) && x.provider !== 'VTU 4')
          commands.append(btn('Check now', () => act({ action: 'check', id: x.id })));
        if (x.origin === 'batch' && ['review', 'matched', 'pending'].includes(x.state)) {
          for (const [label, v] of [
            ['Confirm delivery', 'delivered'],
            ['Refund', 'refunded'],
          ]) {
            if ((x.seen_success || x.state === 'matched') && v === 'refunded') continue;
            commands.append(
              btn(
                label,
                () =>
                  ask(
                    { action: v, id: x.id },
                    label + '?',
                    `${x.provider} · ${x.ref}\n${x.kind} · …${x.suffix} · ₦${x.debit}\nOnly proceed after independent verification with the provider. Re-enter the reference. Minimum age: 10 minutes.`,
                    true,
                  ),
                v === 'refunded' ? 'd-danger' : '',
              ),
            );
          }
        }
        $('rows').append(
          box(
            'd-item',
            box(
              'd-line',
              el('strong', `${x.provider} · ${x.kind} · ${x.origin}`),
              el(
                'span',
                x.state,
                'd-pill ' + (['pending', 'matched', 'review'].includes(x.state) ? 'd-warn' : ''),
              ),
            ),
            el('div', x.ref, 'd-id'),
            el(
              'small',
              `Account ${x.uid} · …${x.suffix || '—'} · ${x.source_id}${x.series ? ' · ' + x.series + ' · ' + x.request_id : ''}`,
            ),
            el(
              'small',
              `${x.reason?.replaceAll('_', ' ') || 'Waiting for provider'} · ${x.tries} checks · ${date(x.checked || x.created)} WAT`,
            ),
            commands,
          ),
        );
      }
      $('pages').replaceChildren();
      if (page)
        $('pages').append(
          btn('Previous', () => {
            page--;
            load();
          }),
        );
      if (a.more)
        $('pages').append(
          btn('Next', () => {
            page++;
            load();
          }),
        );
      $('recent').replaceChildren(
        ...a.recent.map((x) =>
          box(
            'd-item',
            box('d-line', el('strong', x.product), el('span', x.channel, 'd-pill')),
            el('small', `${x.uid} · ${x.request_id} · ${x.id}`),
            el(
              'p',
              `${x.repeat} · ${x.delivered}/${x.total} delivered · ${x.skipped} skipped · ${x.scheduled} scheduled`,
            ),
            el('small', 'Next: ' + date(x.next_run)),
          ),
        ),
      );
      $('events').replaceChildren(
        ...a.logbook.map((x) =>
          box(
            'd-item',
            el('strong', x.event),
            el('small', `${x.actor} · ${date(x.created)} WAT · ${x.ref}`),
            el('p', x.detail),
          ),
        ),
      );
      $('providers').textContent =
        `Credentials detected: ${a.ready.join(', ') || 'none'}. Not a live balance or access check.\n${(a.health || []).map((x) => `${x.provider}: ${x.open} outstanding · ${x.review} to review · Last response/check: ${date(x.checked)}`).join('\n')}\n${a.failedNotices} notices need a retry.`;
      if (reset || !config || pane !== 'settings') {
        config = cfg;
        $('pace').value = cfg.pace;
        $('delays').value = cfg.delays.join(', ');
        for (const k of keys) $(k).checked = cfg[k];
        $('air').value = cfg.air;
      }
    } catch (e) {
      news(e.message, true);
    }
  }
  $('rules').onsubmit = (e) => {
    e.preventDefault();
    if (!config) return;
    const b = {
      action: 'settings',
      pace: Number($('pace').value),
      delays: $('delays').value.split(',').map(Number),
      revision: config.revision,
      air: $('air').value,
    };
    for (const k of keys) b[k] = $(k).checked;
    ask(
      b,
      'Apply automation settings?',
      `Bulk airtime: ${b.air}\nThrottle: ${b.pace}s · Delays: ${b.delays.join(', ')}\nVerification: ${b.verify ? 'On' : 'Off'}\nAutomatic success: ${b.settle ? 'On' : 'Off'}\nVerified batch reversals: ${b.refunds ? 'On' : 'Off'}\nLive sends: ${b.enabled ? 'On · real wallet charges' : 'Off'}`,
    );
  };
  $('hooks').onclick = () =>
    ask(
      { action: 'retry_hooks' },
      'Retry failed webhooks?',
      'Requeue up to 100 exhausted Dispatch events. Subscribers must deduplicate by event ID.',
    );
  $('export').onclick = () => {
    if (!snapshot.length) return news('No rows to export.');
    const cols = Object.keys(snapshot[0]);
    const csv = [cols, ...snapshot.map((row) => cols.map((k) => row[k]))]
      .map((r) =>
        r
          .map(
            (v) =>
              '"' +
              String(v ?? '')
                .replace(/^[\s]*[=+@-]/, (x) => "'" + x)
                .replaceAll('"', '""') +
              '"',
          )
          .join(','),
      )
      .join('\r\n');
    const link = el('a');
    link.download = 'dispatch-page-' + (page + 1) + '.csv';
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  };
  $('refresh').onclick = () => load(true);
  $('retry').onclick = () => act({ action: 'retry_notices' });
  $('all').onclick = () =>
    ask(
      { action: 'all' },
      'Recheck outstanding orders?',
      'Queues up to 100 eligible checks across all accounts, ignoring filters. No new purchase is sent. Current settlement rules apply.',
    );
  $('find').onsubmit = (e) => {
    e.preventDefault();
    page = 0;
    load();
  };
  for (const b of $('tabs').children)
    b.onclick = () => {
      pane = b.dataset.pane;
      for (const t of $('tabs').children) {
        $(t.dataset.pane).hidden = t !== b;
        t.toggleAttribute('aria-current', t === b);
      }
      news('');
      load(true);
    };
  $('tabs').firstElementChild.click();
  setInterval(() => {
    if (pane !== 'settings' && !document.hidden && !dialog.open && !busy) load();
  }, 30000);
})();
