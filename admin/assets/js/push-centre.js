(() => {
  'use strict';
  const $ = (k) => document.getElementById(k),
    el = (tag, cls, ...xs) => {
      const n = document.createElement(tag);
      n.className = cls;
      n.append(...xs.filter((x) => x != null));
      return n;
    },
    div = (c, ...x) => el('div', c, ...x),
    b = (t) => el('b', '', t),
    small = (t) => el('small', '', t),
    h = (t) => el('h2', '', t),
    line = (...x) => div('pc-line', ...x),
    panel = (...x) => div('pc-panel', ...x),
    tag = (t, c = '') => el('span', 'pc-dot ' + c, t),
    stat = (t, v, n) => div('pc-stat', small(t), b(v), small(n));
  const api = (p, data) => IAPush.api('admin/push/' + p, data),
    date = (x) =>
      new Date(x).toLocaleString('en-NG', {
        timeZone: 'Africa/Lagos',
        dateStyle: 'medium',
        timeStyle: 'short',
      }) + ' WAT';
  let model,
    tab = 'Compose',
    selected = new Set(),
    reviewed,
    filter = 'All',
    busy = false;
  const modal = $('confirmPush');
  function note(text = '', bad = false) {
    $('pcAlert').textContent = text;
    $('pcAlert').className = bad ? 'pc-warn' : '';
    if (text) $('pcAlert').scrollIntoView({ block: 'nearest' });
  }
  function wire(n, fn) {
    n.onclick = async () => {
      if (busy) return;
      busy = true;
      n.disabled = true;
      $('pcError').textContent = '';
      note();
      try {
        await fn();
      } catch (e) {
        if (modal.open) $('pcError').textContent = e.message;
        else {
          note(e.message, true);
          if (n.id === 'test') $('testNote').textContent = e.message;
        }
      } finally {
        n.disabled = false;
        busy = false;
      }
    };
    return n;
  }
  const btn = (t, fn) => wire(el('button', '', t), fn);
  function show(t) {
    tab = t;
    $('compose').hidden = tab !== 'Compose';
    $('other').hidden = tab === 'Compose';
    $('other').replaceChildren();
    $('nav').replaceChildren(
      ...['Compose', 'History', 'Templates', 'Automation'].map((x) => {
        const n = btn(x, () => show(x));
        if (tab === x) n.setAttribute('aria-current', 'page');
        return n;
      }),
    );
    if (!model) return;
    if (tab === 'History') history();
    if (tab === 'Templates') templates();
    if (tab === 'Automation') automatic();
  }
  async function refresh() {
    model = await api('dashboard');
    const { counts, settings, metrics, ready, platforms } = model;
    $('stats').replaceChildren(
      stat('Devices', counts.devices, counts.customers + ' linked customers'),
      stat('Displayed', metrics.shown, 'Confirmed · 24h'),
      stat('Opened', metrics.opened, 'Notification taps · 24h'),
      stat('Needs review', metrics.failed, 'Failed or unknown · 24h'),
    );
    $('health').replaceChildren(
      h('Service health'),
      line(b('Signing keys'), tag(ready ? 'Valid pair' : 'Check VAPID', ready ? 'pc-on' : 'pc-warn')),
      line(
        b('Queue worker'),
        tag(settings.online ? 'Online' : 'Check worker', settings.online ? 'pc-on' : 'pc-warn'),
      ),
      small(settings.heartbeat ? 'Last check: ' + date(settings.heartbeat) : 'Waiting for first check'),
      div('pc-row', ...platforms.map((x) => tag(x.platform + ' · ' + x.total))),
      small(
        'Installed apps are counted under PWA. Display and tap counts include customer device tests.',
      ),
    );
    show(tab);
  }
  const message = () => ({ title: $('title').value, body: $('body').value, url: $('url').value });
  function preview() {
    const m = message();
    $('pt').textContent = m.title || 'Your notification title';
    $('pb').textContent = m.body || 'Your message appears here as you type.';
    $('counter').textContent = `${m.title.length}/70 title · ${m.body.length}/240 message`;
    $('size').textContent =
      selected.size && $('audience').value === 'Selected' ? selected.size + ' selected' : 'Draft';
    $('picked').textContent = selected.size + ' selected across searches';
  }
  function reuse(x = {}) {
    for (const k of ['title', 'body', 'url']) $(k).value = x[k] || (k === 'url' ? '/dashboard' : '');
    selected.clear();
    $('audience').value = '';
    $('people').hidden = true;
    $('when').value = 'now';
    $('timing').hidden = true;
    $('due').value = '';
    show('Compose');
    preview();
    $('title').focus();
  }
  async function users() {
    const { users } = await api('users?q=' + encodeURIComponent($('term').value));
    $('users').replaceChildren(
      ...users.map((x) => {
        const i = el('input', '');
        i.type = 'checkbox';
        i.checked = selected.has(x.uid);
        i.onchange = () => {
          if (i.checked) selected.add(x.uid);
          else selected.delete(x.uid);
          preview();
        };
        return div(
          'pc-row',
          el(
            'label',
            '',
            i,
            div('', b(x.full_name || x.uid), small(`${x.email} · ${x.devices} devices`)),
          ),
        );
      }),
    );
    if (!users.length) $('users').append(small('No linked customers found.'));
  }
  function history() {
    const card = panel(
      line(h('Delivery history'), btn('Refresh results', refresh)),
      small(
        'Latest 100 campaigns · accepted means the push service took the message. Displayed and opened require device receipts.',
      ),
    );
    const tabs = div('pc-tabs');
    for (const t of ['All', 'Waiting', 'Issues']) {
      const x = btn(t, () => {
        filter = t;
        show('History');
      });
      x.setAttribute('aria-pressed', filter === t);
      tabs.append(x);
    }
    card.append(tabs);
    const rows = model.campaigns.filter(
      (x) => filter === 'All' || (filter === 'Waiting' ? x.waiting : x.failed || x.stopped),
    );
    if (!rows.length) card.append(div('pc-empty', 'No campaigns in this view.'));
    for (const x of rows) {
      const buttons = div(
        'pc-flex',
        btn('Reuse', () => reuse(x)),
      );
      if (x.waiting)
        buttons.append(
          btn('Stop remaining', async () => {
            if (
              !window.confirm('Stop waiting deliveries? Already submitted messages cannot be recalled.')
            )
              return;
            await api('cancel', { id: x.id });
            await refresh();
          }),
        );
      card.append(
        div(
          'pc-change',
          line(
            b(x.title),
            tag(
              x.cancelled
                ? 'Stopped'
                : x.waiting
                  ? 'Queued'
                  : x.sending
                    ? 'Sending'
                    : x.failed || x.stopped
                      ? 'Review'
                      : 'Complete',
              x.failed || x.stopped ? 'pc-warn' : 'pc-on',
            ),
          ),
          small(x.body),
          small(`${x.audience} · ${x.total} devices · ${date(x.due)} · ${x.actor}`),
          div(
            'pc-flex',
            ...['waiting', 'sending', 'accepted', 'shown', 'opened', 'failed', 'stopped'].map((k) =>
              tag(`${x[k]} ${k}`, k === 'failed' && x[k] ? 'pc-warn' : ''),
            ),
          ),
          x.issues ? el('small', 'pc-neg', x.issues) : null,
          buttons,
        ),
      );
    }
    $('other').append(card);
  }
  function templates() {
    const card = panel(
      h('Saved templates'),
      small('Reusing a message never restores recipients or schedules.'),
    );
    if (!model.templates.length)
      card.append(div('pc-empty', 'Write a message in Compose and save it as a template.'));
    for (const x of model.templates)
      card.append(
        div(
          'pc-change',
          b(x.title),
          small(x.body),
          line(
            btn('Use template', () => reuse(x)),
            btn('Remove', async () => {
              if (window.confirm('Remove template?')) {
                await api('remove-template', { id: x.id });
                await refresh();
              }
            }),
          ),
        ),
      );
    $('other').append(card);
  }
  function automatic() {
    const active = !!model.settings.inbox_since;
    $('other').append(
      panel(
        line(h('Inbox reminders'), tag(active ? 'On' : 'Off', active ? 'pc-on' : '')),
        el(
          'p',
          '',
          'Send one private reminder per registered device when a new unread notification appears in a customer’s IA Café inbox. No balance or message details appear on the lock screen.',
        ),
        small(
          'Checks every 30 seconds while running. Only new, unexpired inbox entries from the last 10 minutes qualify. This does not create transaction events.',
        ),
        model.settings.inbox_error
          ? el('p', 'pc-neg', 'Unable to read the notifications table. Check database permissions.')
          : null,
        btn(active ? 'Turn off' : 'Turn on', async () => {
          if (
            !window.confirm(
              active
                ? 'Stop new inbox reminders?'
                : 'Enable automatic reminders for subscribed customers?',
            )
          )
            return;
          await api('inbox', { active: !active });
          await refresh();
        }),
      ),
    );
  }
  $('title').oninput = $('body').oninput = preview;
  $('when').onchange = () => {
    $('timing').hidden = $('when').value === 'now';
  };
  $('audience').onchange = () => {
    $('people').hidden = $('audience').value !== 'Selected';
    preview();
    if (!$('people').hidden) users().catch((e) => note(e.message, true));
  };
  wire($('search'), users);
  wire($('refresh'), refresh);
  wire($('new'), () => reuse());
  wire($('save'), async () => {
    await api('template', message());
    await refresh();
    note('Template saved.');
  });
  wire($('test'), async () => {
    if (!message().title.trim() || !message().body.trim())
      throw Error('Enter a title and message before testing.');
    await IAPush.permit();
    $('testNote').textContent = 'Sending test…';
    const subscription = await IAPush.connect(false);
    await api('test', { ...message(), subscription });
    $('testNote').textContent = 'Test accepted by the push service. Check this device.';
  });
  wire($('review'), async () => {
    const later = $('when').value === 'later';
    if (later && !$('due').value) throw Error('Choose a Lagos date and time.');
    const payload = {
      ...message(),
      audience: $('audience').value,
      ids: [...selected],
      due: later ? new Date($('due').value + ':00+01:00').toISOString() : null,
    };
    const v = await api('review', payload);
    reviewed = { ...payload, id: v.id, token: v.token };
    $('summary').replaceChildren(
      div('pc-change', b(payload.title), small(payload.body)),
      div('pc-note', `${v.customers} customers · ${v.devices} devices · ${payload.audience}`),
      small(payload.url + ' · ' + (later ? date(payload.due) : 'Send immediately')),
      small(
        'Anyone with access to the lock screen may see this message. Never include PINs or private account details.',
      ),
    );
    $('send').textContent = later ? 'Confirm schedule' : 'Confirm send';
    modal.showModal();
  });
  $('back').onclick = () => {
    if (!busy) modal.close();
  };
  modal.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  wire($('send'), async () => {
    await api('send', reviewed);
    modal.close();
    reuse();
    filter = 'All';
    tab = 'History';
    await refresh();
    note('Campaign queued. Refresh results to see device receipts.');
  });
  show('Compose');
  preview();
  refresh().catch((e) => note(e.message, true));
})();
