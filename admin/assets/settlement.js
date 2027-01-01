(() => {
  const { root, heading, api, dialog, esc: e, date, money, toast, $, form, i } = Studio;
  function evidence(a) {
    if (!a.held) return '';
    const rows = a.evidence?.rows || [];
    return `<section id="hold-evidence"><h3>Shared legacy ID · review only</h3><p>Settlement key ${e(a.order.origin_id)}. Check the provider receipt and wallet statement separately for this request.</p>
    ${rows.map((r) => `<article class="step"><strong>${r.original ? 'Original entry' : 'Related entry'} · ${label(r.direction)}</strong><small>${when(r.created_at)} · ${label(r.type)} · ${label(r.status)}${r.equal_opposite ? ' · equal and opposite change' : ''}</small></article>`).join('')}
    <p>${rows.length === 1 ? 'No other same-account reference match. ' : a.evidence?.more ? 'Showing the first ten related entries. ' : ''}A reference match or status alone cannot confirm or rule out a refund.</p></section>`;
  }
  const statuses = {
    all: 'All states',
    open: 'All pending orders',
    attempted: 'Checked orders',
    settled: 'Engine successes',
    review: 'Needs review',
    held: 'Shared legacy IDs',
    awaiting: 'Awaiting verification',
    processing: 'Processing',
    pending: 'Pending',
    successful: 'Successful',
    failed: 'Failed',
    refunded: 'Refunded',
    returns: 'Returns',
  };
  const label = (v) => e((v || '—').replaceAll('_', ' ')),
    when = (v) => (v ? date(v) : '—');
  const timeline = (rows) =>
    rows
      .map(
        (x) =>
          `<article class="step"><small>${when(x.at)} · ${e(x.actor)}</small><strong>${label(x.action)}</strong>${Object.keys(x.details || {}).length ? `<pre>${e(JSON.stringify(x.details, null, 2))}</pre>` : ''}</article>`,
      )
      .join('') || '<p>No events yet.</p>';
  heading(
    'Settlement centre',
    'Wallet and developer orders · West Africa Time',
    `<button id="special">Service ledgers</button><button id="workers">${i('settings')} Providers</button><button id="refresh" class="primary">${i('refresh-cw')} Refresh</button>`,
  );
  root.insertAdjacentHTML(
    'beforeend',
    `<section class="recon"><div id="signal"></div><div id="setup" aria-live="polite"></div><div id="totals" aria-label="All indexed engine jobs"></div><form id="query"><input aria-label="Reference or user" name="q" placeholder="ID or reference" maxlength="150"><select name="status" aria-label="Status">${Object.entries(
      statuses,
    )
      .map(([k, v]) => `<option value="${k}">${v}</option>`)
      .join(
        '',
      )}</select><select name="channel" aria-label="Channel"><option value="">Both channels</option><option value="web">Web ledger</option><option value="api">Developer API</option><option value="ledger">Include API mirrors</option></select><input name="service" aria-label="Service" placeholder="Service"><input name="provider" aria-label="Provider" placeholder="Provider"><button class="primary">Search</button></form><section id="orders" aria-live="polite"></section><div class="spread"><button id="back">Previous</button><span id="position"></span><button id="more">Next</button></div></section>`,
  );
  let page = 1,
    data,
    serial = 0;
  $('query').elements.q.value = new URLSearchParams(location.search).get('q') || '';
  async function load() {
    const n = ++serial;
    $('orders').textContent = 'Reading ledger…';
    $('setup').replaceChildren();
    $('workers').disabled = $('back').disabled = $('more').disabled = true;
    try {
      const d = await api(
        'settlement?' + new URLSearchParams(new FormData($('query'))) + '&page=' + page,
      );
      if (serial !== n) return;
      data = d;
      const workers = d.providers.filter((x) => x.method || x.native);
      const ctr = d.controls.filter((c) => c.enabled && workers.some((x) => x.id === c.name));
      const pending = d.configuration === 'restart';
      const setup = $('setup');
      const action =
        d.configuration === 'off' ? 'enable' : d.active && !d.pilot && ctr.length ? 'pause' : '';
      const title = pending
        ? 'Saved · restart required'
        : !d.active
          ? 'Start automatic verification'
          : ctr.length
            ? 'Provider checks enabled'
            : 'Choose your providers';
      const note = pending
        ? 'Restart the backend service, then refresh this page. All six workers will start paused.'
        : !d.active
          ? 'Save the setting here, then restart the backend once. This does not enable engine refunds.'
          : ctr.length
            ? 'Manage each worker under Providers. Pausing does not cancel checks already in progress.'
            : 'The centre scans orders. Open Providers to enable checks for a verified account.';
      setup.innerHTML = `<div><strong>${title}</strong><small>${note}</small></div>${action ? `<button id="engineAction" class="${action === 'enable' ? 'primary' : ''}">${action === 'enable' ? 'Enable verification' : 'Pause all workers'}</button>` : d.active ? '<button id="chooseWorkers">Choose providers</button>' : ''}`;
      if ($('chooseWorkers')) $('chooseWorkers').onclick = () => $('workers').click();
      if (action)
        $('engineAction').onclick = () => {
          const enable = action === 'enable';
          form(
            enable ? 'Enable verification?' : 'Pause all six workers?',
            enable
              ? '<p>On the next backend restart, the centre takes over scheduled checks from legacy workers. Use an isolated test database. Confirm old processes are stopped before restarting.</p><p>Providers start paused. This does not enable automatic refunds or stop other payment activity.</p>'
              : '<p>This pauses new provider and specialist checks. Ledger scans, payments, callbacks and in-flight work can continue. Resume individual workers in Providers.</p>',
            enable ? 'Save setting' : 'Pause workers',
            async () => {
              await api('settlement/settings', { action, confirmed: true });
              await load();
            },
          );
        };
      $('signal').innerHTML =
        `<div><small>SETTLEMENT MODE</small><strong>${d.pilot ? 'Managed routes' : d.active ? 'Verification' : pending ? 'Restart needed' : 'Worker off'}</strong></div><div><small>WORKERS ENABLED</small><strong>${ctr.length} / ${d.providers.filter((x) => x.method || x.native).length}</strong></div><div><small>ENGINE REFUNDS</small><strong>${d.refunds ? 'Selected routes' : 'Disabled'}</strong></div>`;
      $('totals').innerHTML = [
        ['awaiting', 'In queue', d.stats.queued],
        ['attempted', 'Attempts', d.stats.attempts],
        ['settled', 'Settled', d.stats.settled],
        ['returns', 'Refunds', d.stats.refunded],
        ['review', 'For review', d.stats.review],
      ]
        .map(
          ([k, name, count]) =>
            `<button data-stat="${k}"><small>${name}</small><strong>${e(String(count))}</strong>${k === 'returns' ? `<small>${money(d.stats.returned)}</small>` : ''}</button>`,
        )
        .join('');
      $('totals').onclick = (evt) => {
        const b = evt.target.closest('[data-stat]');
        if (!b) return;
        const f = $('query');
        f.reset();
        f.elements.status.value = b.dataset.stat;
        page = 1;
        load();
      };
      $('orders').innerHTML = d.orders.length
        ? `<div class="scroll"><table><thead><tr><th>Order / customer</th><th>Provider / lookup ID</th><th>Ledger</th><th>Verification</th><th>Last / next</th><th></th></tr></thead><tbody>${d.orders.map((x, k) => `<tr><td><strong>${e(x.client_ref || '#' + x.origin_id)}</strong><small>${e(x.uid)} · ${e(x.source)} / ${label(x.service)}</small></td><td>${e(x.vendor || x.provider)}<small>${e(x.ref || 'No proven reference')}</small></td><td><strong>${x.amount == null ? 'Unknown charge' : money(x.amount)}</strong><small>${label(x.status)}</small></td><td><span class="phase ${['review', 'observed'].includes(x.state) ? 'amber' : ''}">${x.held ? 'Identity hold' : label(x.state || 'not tracked')}</span><small>${x.tries || 0} attempts</small></td><td>${when(x.checked)}<small>${when(x.due)}</small></td><td><button data-row="${k}">Inspect</button></td></tr>`).join('')}</tbody></table></div>`
        : '<p>No orders match these filters.</p>';
      $('position').textContent = 'Page ' + page;
      $('more').disabled = !d.more;
      $('back').disabled = page === 1;
      $('workers').disabled = false;
    } catch (err) {
      $('orders').textContent = err.message;
    }
  }
  $('query').onsubmit = (ev) => {
    ev.preventDefault();
    page = 1;
    load();
  };
  $('refresh').onclick = load;
  $('back').onclick = () => {
    page--;
    load();
  };
  $('more').onclick = () => {
    page++;
    load();
  };
  $('orders').onclick = async (ev) => {
    const row = data.orders[ev.target.dataset.row];
    if (!row) return;
    const path = `settlement/${row.source}/${row.origin_id}`;
    try {
      const a = await api(path),
        x = a.order;
      const d = dialog(
        'Order review',
        `<div class="detail"><h3>${e(x.client_ref)} · ${x.amount == null ? 'Unknown charge' : money(x.amount)}</h3><p>${e(x.uid)} · ${label(x.service)} · ${label(x.status)}</p><p>${e(x.vendor || x.provider)} / ${e(x.ref || 'Unknown reference')}</p>${evidence(a)}<p>${a.owned ? 'Bound debit' : 'Outside automatic settlement'} · ${label(a.state)}<br>${label(a.reason)}</p><p>${a.attempts || 0} attempts · Last ${when(a.checked)} · Next ${when(a.due)}</p>${a.refund ? `<p>Returned ${money(a.refund.amount)} · ${e(a.refund.refund_ref)} · ${when(a.refund.at)}</p>` : ''}<h3>Provider result · filtered</h3><pre>${a.receipt ? e(JSON.stringify(a.receipt, null, 2)) : 'No saved verification'}</pre><div class="flex">${a.lookup ? '<button data-op="lookup">Lookup only</button>' : ''}${a.retry ? `<button class="primary" data-op="retry">${a.reason === 'settlement_error' ? 'Reverify & retry settlement' : 'Retry verification'}</button>` : ''}<button data-op="review">Record review</button></div><h3>Activity</h3>${timeline(a.events)}</div>`,
      );
      d.querySelectorAll('[data-op]').forEach(
        (b) =>
          (b.onclick = () => {
            const action = b.dataset.op;
            form(
              b.textContent,
              `<p>${action === 'retry' ? 'A fresh receipt may settle eligible bound orders. No force refund.' : action === 'lookup' ? 'Schedules a read-only check. No settlement.' : 'Adds an audit note only.'}</p><label>Reason · do not include secrets<input name="reason" required minlength="6" maxlength="180"></label>`,
              'Confirm',
              async (v) => {
                await api(path, { action, reason: v.reason });
                d.close();
                toast('Request recorded');
                load();
              },
            );
          }),
      );
    } catch (err) {
      toast(err.message, true);
    }
  };
  $('special').onclick = async () => {
    try {
      const a = await api('settlement/special'),
        d = dialog(
          'Service ledgers',
          `<div class="detail"><p>Read-only service rows. These may also have wallet entries. Do not add them together.</p><form id="slice" class="stack"><select name="key">${a.sources.map((k) => `<option>${e(k)}</option>`).join('')}</select><input name="q" placeholder="Exact ID or reference"><button>Read ledger</button></form><div id="srows"></div><div class="flex"><button id="prevS">Previous</button><button id="nextS">Next</button></div></div>`,
        );
      let pg = 1;
      const read = async () => {
        try {
          const v = await api(
            'settlement/special?' + new URLSearchParams(new FormData($('slice'))) + '&page=' + pg,
          );
          if (!d.open) return;
          $('srows').innerHTML = v.missing
            ? 'Source table not installed.'
            : v.rows
                .map(
                  (y) =>
                    `<article class="step"><small>${when(y.created_at)} · ${e(y.uid || y.record)}</small><strong>${e(y.client_ref)} · ${label(y.status)}</strong>${e(y.vendor)} ${e(y.upstream)} ${y.amount ? money(y.amount) : ''}</article>`,
                )
                .join('') || 'No matching rows';
          $('prevS').disabled = pg === 1;
          $('nextS').disabled = !v.more;
        } catch (e) {
          toast(e.message, true);
        }
      };
      $('prevS').onclick = () => {
        pg--;
        read();
      };
      $('nextS').onclick = () => {
        pg++;
        read();
      };
      $('slice').onsubmit = (ev) => {
        ev.preventDefault();
        pg = 1;
        read();
      };
      read();
    } catch (e) {
      toast(e.message, true);
    }
  };
  $('workers').onclick = () => {
    const d = dialog(
      'Provider controls',
      `<div class="detail"><p>Pause stops new checks and managed debits on this route, not in-flight specialist work. Unbound orders are review only.</p>${data.providers
        .map((a) => {
          const c = data.controls.find((c) => c.name === a.id);
          return `<article class="step"><div class="spread"><strong>${e(a.label)}</strong>${(a.method || a.native) && data.active && c ? `<button data-p="${a.id}">${c.enabled ? 'Pause' : 'Enable'}</button>` : ''}</div><small>${e([a.mode || a.method, a.services.join(', ')].filter(Boolean).join(' · '))}</small>${a.method ? `<small>${a.scopes.length ? 'Managed: ' + e(a.scopes.join(', ')) + (a.refunds ? ' · refunds armed' : ' · refunds off') : 'Verification only'}</small>` : ''}${a.method || a.native ? `<small>Heartbeat ${when(c?.heartbeat)} · ${label(c?.last_result)}</small>` : ''}</article>`;
        })
        .join(
          '',
        )}<h3>Service tasks</h3><p>These run on the same clock. The time is the last local task check, not proof of delivery.</p>${data.lifecycle.map((x) => `<article class="step"><strong>${e(x.name)}</strong><small>${x.busy ? 'Running' : x.error ? 'Check logs' : when(x.last)}</small></article>`).join('')}<button id="audit">Control history</button></div>`,
    );
    $('audit').onclick = async () => {
      try {
        dialog('Control history', timeline((await api('settlement/activity')).events));
      } catch (e) {
        toast(e.message, true);
      }
    };
    d.querySelectorAll('[data-p]').forEach(
      (b) =>
        (b.onclick = () => {
          const id = b.dataset.p,
            enabled = b.textContent === 'Enable';
          form(
            b.textContent + ' ' + id,
            `<p>${enabled ? 'This can send real lookup requests. Confirm the merchant account and worker ownership first.' : 'New pilot checkouts for this route will be blocked.'}</p>`,
            'Confirm',
            async () => {
              await api('settlement/worker', { id, enabled });
              d.close();
              load();
            },
          );
        }),
    );
  };
  load();
})();
