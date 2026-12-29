(() => {
  const $ = (id) => document.getElementById(id),
    root = '/api/admin/email/',
    make = (tag, text, cls = '') => {
      const el = document.createElement(tag);
      el.textContent = text;
      el.className = cls;
      return el;
    },
    time = (v) =>
      v ? new Date(v).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not yet',
    label = (v) => v.replaceAll('-', ' ').replace(/^./, (x) => x.toUpperCase());
  let issue = '',
    snapshot,
    offset = 0,
    seq = 0,
    searchTimer,
    nonce = crypto.randomUUID(),
    filterTimer;
  const selected = new Set();
  const notice = (text, error = false) => {
    const box = $('mailNotice');
    box.hidden = !text;
    box.textContent = text;
    box.className = error ? 'merror' : '';
    if (text) box.scrollIntoView({ block: 'nearest' });
  };
  async function run(fn, b) {
    if (b) b.disabled = true;
    notice('');
    try {
      await fn();
    } catch (e) {
      notice(e.message || 'Unable to reach the server.', true);
    } finally {
      if (b) b.disabled = false;
    }
  }
  async function api(path, method = 'GET', data) {
    const multi = data instanceof FormData;
    const res = await fetch(root + path, {
      method,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'X-IA-Console': '1',
        ...(multi ? {} : { 'Content-Type': 'application/json' }),
      },
      body: multi ? data : data ? JSON.stringify(data) : undefined,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.success)
      throw Error(d.msg || d.message || 'Email centre unavailable. Check your owner session.');
    return d;
  }
  function tab(t) {
    for (const b of document.querySelectorAll('#mailDesk [data-tab]')) {
      $(b.dataset.tab).hidden = b.dataset.tab !== t;
      b.setAttribute('aria-pressed', b.dataset.tab === t);
    }
    if (t === 'compose') run(campaignList);
    if (t === 'reports') run(reports);
  }
  for (const b of document.querySelectorAll('#mailDesk [data-tab],#mailDesk [data-go]'))
    b.onclick = () => tab(b.dataset.tab || b.dataset.go);
  const options = (k, values, base = 1) => {
    const el = $(k),
      prev = el.value;
    el.options.length = base;
    for (const v of values) el.add(new Option(label(v), v));
    el.value = prev;
  };
  async function summary() {
    const d = await api('summary');
    snapshot = d;
    const { control: c, configuration: f } = d;
    for (const k of ['total', 'delivered', 'pending', 'issues'])
      $(k).textContent = d.counts[k].toLocaleString('en-NG');
    $('modeLabel').textContent =
      !f.from || !f.key
        ? 'Sender setup incomplete'
        : f.mode === 'live'
          ? c.transactional
            ? 'Live · Transactional mail on'
            : 'Live · Transactional mail paused'
          : f.mode === 'test'
            ? 'Test mode · Owner only'
            : 'Sending disabled';
    $('testMail').disabled = !(f.from && f.key && f.owner && f.mode !== 'off');
    $('saveSettings').disabled = false;
    for (const k of ['transactional', 'campaigns', 'welcome']) $(k).checked = c[k];
    $('workerState').textContent = c.running ? 'Worker online' : 'Worker offline';
    $('queueBtn').disabled = !(c.campaigns && c.running && f.mode === 'live' && f.key && f.from);
    $('queueBtn').title = $('queueBtn').disabled
      ? 'Requires live mode, notices enabled and an active worker.'
      : '';
    options('category', d.categories);
    options('state', d.states, 2);
    const info = $('setupInfo');
    info.replaceChildren();
    for (const [key, v] of Object.entries({
      Mode: label(f.mode),
      'Owner login': f.owner || 'Not configured',
      Sender: f.from || 'Not configured',
      Support: f.support || 'Not configured',
      'Resend key': f.key ? 'Present' : 'Missing',
      'Webhook secret': f.webhook ? 'Present' : 'Missing',
      'Last signed event': time(c.event_at),
      'Email worker': c.running ? 'Online' : 'Offline',
      'Last heartbeat': time(c.worker_at),
    }))
      info.append(make('dt', key), make('dd', v));
  }
  const filters = () =>
    new URLSearchParams({
      issue,
      q: $('search').value.trim(),
      state: $('state').value,
      category: $('category').value,
      days: $('days').value,
    });
  async function activity() {
    const n = ++seq,
      box = $('activityList');
    box.textContent = 'Loading activity…';
    const d = await api('activity?' + filters() + '&offset=' + offset);
    if (seq !== n) return;
    box.replaceChildren();
    if (!d.items.length)
      box.append(
        make('p', 'No matching email activity. Try another period or send an owner test.', 'mempty'),
      );
    for (const row of d.items) {
      const card = make('details', '', 'mrecord'),
        head = make('summary', '');
      head.append(
        make('span', label(row.category), 'mtype'),
        make('span', row.recipient),
        make('time', time(row.created_at)),
        make('span', label(row.state), 'mbadge m-' + row.state),
      );
      card.append(head);
      if (row.detail) card.append(make('p', row.detail, 'merror'));
      card.append(
        make('p', `Updated ${time(row.updated_at)} · ${row.attempts} attempt(s)`),
        make('p', 'Activity ID: ' + row.id),
        make('p', 'Provider ID: ' + (row.provider_id || 'Unconfirmed')),
      );
      box.append(card);
    }
    $('prev').disabled = !offset;
    $('next').disabled = !d.more;
    $('pageNo').textContent = (issue ? label(issue) + ' · ' : '') + 'Page ' + (offset / 25 + 1);
  }
  const refresh = async () => {
    await summary();
    await activity();
    if (!$('compose').hidden) await campaignList();
    if (!$('reports').hidden) await reports();
  };
  $('refreshBtn').onclick = () => run(refresh, $('refreshBtn'));
  $('prev').onclick = () => {
    offset = Math.max(0, offset - 25);
    run(activity);
  };
  $('next').onclick = () => {
    offset += 25;
    run(activity);
  };
  $('mailFilters').onsubmit = (e) => e.preventDefault();
  $('mailFilters').oninput = () => {
    issue = '';
    clearTimeout(filterTimer);
    offset = 0;
    filterTimer = setTimeout(() => run(activity), 220);
  };
  $('seeIssues').onclick = () => {
    $('reportDays').value = '1';
    tab('reports');
  };
  $('reportDays').onchange = () => run(reports);
  async function reports() {
    const days = $('reportDays').value;
    const d = await api('issues?days=' + days);
    if (days !== $('reportDays').value) return;
    const box = $('reportRows');
    box.textContent = d.groups.length ? '' : 'No delivery issues recorded in this period.';
    for (const g of d.groups) {
      const row = make('article', '', 'mrecord');
      const b = make('button', 'View ' + g.amount + ' affected');
      b.onclick = () => {
        tab('activity');
        $('mailFilters').reset();
        $('state').value = g.state;
        $('days').value = days;
        issue = g.error_code || '';
        offset = 0;
        run(activity);
      };
      row.append(
        make('strong', label(g.state) + ' · ' + (g.error_code || 'check provider')),
        make('p', g.detail + ' Last update: ' + time(g.latest)),
        b,
      );
      box.append(row);
    }
  }
  $('exportMail').onclick = () =>
    run(async () => {
      const r = await fetch(root + 'activity.csv?' + filters(), { headers: { Accept: 'text/csv' } });
      if (!r.ok || !r.headers.get('content-type')?.startsWith('text/csv'))
        throw Error((await r.json().catch(() => ({}))).msg || 'Cannot export activity.');
      const link = make('a', '');
      link.href = URL.createObjectURL(await r.blob());
      link.download = 'ia-cafe-mail.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }, $('exportMail'));
  $('testMail').onclick = () =>
    run(async () => {
      if (!(await Atlas.confirm('Send a test to ' + snapshot.configuration.owner + '?', 'Check delivery')))
        return;
      try {
        const d = await api('test', 'POST', {});
        notice(d.msg);
      } finally {
        await activity();
      }
    }, $('testMail'));
  $('controlForm').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const data = { revision: snapshot.control.revision };
      for (const k of ['transactional', 'campaigns', 'welcome']) data[k] = $(k).checked;
      if (
        !(await Atlas.confirm(
          data.transactional
            ? 'These settings affect new emails. Enabling notices also resumes pending sends.'
            : 'Pausing transactional mail stops password resets, verification codes and receipts.',
          'Change delivery settings?',
        ))
      )
        return;
      await api('settings', 'POST', data);
      await summary();
      notice('Settings saved.');
    }, $('saveSettings'));
  };
  function chips() {
    const box = $('selectedRecipients');
    box.replaceChildren();
    for (const email of selected) {
      const b = make('button', email + ' ×');
      b.type = 'button';
      b.onclick = () => {
        selected.delete(email);
        chips();
      };
      box.append(b);
    }
  }
  $('userSearch').oninput = () => {
    clearTimeout(searchTimer);
    const q = $('userSearch').value.trim();
    $('userResults').replaceChildren();
    if (q.length < 2) return;
    searchTimer = setTimeout(
      () =>
        run(async () => {
          const { data } = await api('users?q=' + encodeURIComponent(q));
          if (q !== $('userSearch').value.trim()) return;
          const box = $('userResults');
          box.textContent = data.length ? '' : 'No eligible customers.';
          for (const u of data) {
            const b = make('button', u.full_name + ' · ' + u.email);
            b.type = 'button';
            b.onclick = () => {
              selected.add(u.email);
              $('userSearch').value = '';
              box.replaceChildren();
              chips();
            };
            box.append(b);
          }
        }),
      300,
    );
  };
  function audience() {
    const all = $('recipientsType').value === 'all';
    $('customRecipientsSection').hidden = all;
    $('confirmBlock').hidden = !all;
    $('confirmAll').required = all;
    $('scheduleOptions').hidden = !$('scheduleCheckbox').checked;
    $('scheduleTime').required = $('scheduleCheckbox').checked;
  }
  $('recipientsType').onchange = audience;
  $('scheduleCheckbox').onchange = audience;
  $('emailForm').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const data = new FormData(),
        all = $('recipientsType').value === 'all';
      if (!all && !selected.size) throw Error('Select a customer.');
      if (all && $('confirmAll').value !== 'SEND ALL') throw Error('Type SEND ALL first.');
      for (const k of ['recipientsType', 'subject', 'body', 'layout', 'color', 'confirmAll'])
        data.set(k, $(k).value);
      data.set('emails', [...selected].join(','));
      data.set('nonce', nonce);
      const date = $('scheduleCheckbox').checked ? new Date($('scheduleTime').value) : null;
      if (date) data.set('schedule', date.toISOString());
      for (const f of $('attachments').files) data.append('attachments', f);
      if (
        !(await Atlas.confirm(
          `${$('subject').value}\n${all ? 'ALL active customers' : selected.size + ' selected customers'} · ${date ? time(date) : 'Next worker run'}\n${$('attachments').files.length} attachments. Each person receives a separate message.`,
          'Queue service notice?',
        ))
      )
        return;
      const d = await api('send', 'POST', data);
      nonce = crypto.randomUUID();
      e.target.reset();
      selected.clear();
      chips();
      audience();
      $('userResults').replaceChildren();
      await campaignList();
      notice(d.msg);
    }, $('queueBtn'));
  };
  async function campaignList() {
    const d = await api('campaigns'),
      box = $('campaignsTable');
    box.textContent = d.campaigns.length ? '' : 'No notices queued.';
    for (const item of d.campaigns) {
      const row = make('article', '', 'mrecord');
      row.append(
        make('strong', item.subject),
        make(
          'p',
          `${time(item.due)} · ${item.total} recipients · ${item.accepted} accepted · ${item.waiting} pending · ${item.sending} sending · ${item.issues} issues${item.cancelled ? ' · Cancelled' : ''}`,
        ),
      );
      if (!item.cancelled && item.waiting) {
        const b = make('button', 'Cancel pending');
        b.onclick = () =>
          run(async () => {
            if (!(await Atlas.confirm('Stop unsent emails for this notice?', 'Cancel pending sends')))
              return;
            const d = await api('campaigns/' + item.id, 'DELETE');
            await campaignList();
            notice(d.msg);
          }, b);
        row.append(b);
      }
      box.append(row);
    }
  }
  run(refresh);
})();
