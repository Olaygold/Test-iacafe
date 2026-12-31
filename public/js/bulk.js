(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    money = (v) => Number(v).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
    date = (v) =>
      new Date(v).toLocaleString('en-GB', {
        timeZone: 'Africa/Lagos',
        dateStyle: 'medium',
        timeStyle: 'short',
      }) + ' WAT',
    dialog = $('box');
  const planning = !!$('date'),
    frequency = () => (planning ? $('repeat').value : 'once');
  let current,
    busy = false,
    historyPage = 1,
    version = 0,
    fetching = 0,
    active = '',
    lastRequest = '';
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function box(cls, ...kids) {
    const x = el('div', null, cls);
    x.append(...kids);
    return x;
  }
  function btn(text, fn) {
    const b = el('button', text);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }
  function report(t, error = false) {
    $('news').textContent = t;
    $('news').className = error ? 'error' : '';
    if (t) $('news').scrollIntoView({ block: 'nearest' });
  }
  async function api(path, body) {
    const r = await fetch((planning ? '/api/schedules' : '/api/bulk') + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-IA-Batch': '1', Accept: 'application/json' },
      cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json();
    if (!r.ok || !d.success)
      throw Object.assign(Error(d.msg || 'Sign in and try again.'), { known: r.status < 500 });
    return d;
  }
  function numbers() {
    return $('phones')
      .value.split(/[\n,;]+/)
      .map((x) =>
        x
          .trim()
          .replace(/[ ()-]/g, '')
          .replace(/^\+?234/, '0'),
      )
      .filter(Boolean);
  }
  function update() {
    const a = numbers(),
      n = new Set(a).size,
      bad = a.filter((p) => !/^0[789]\d{9}$/.test(p)).length,
      r = frequency() === 'once' ? 1 : Number($('runs').value) || 0;
    $('count').textContent = a.length
      ? `${n} unique · ${a.length - n} repeated · ${bad} invalid`
      : 'Separate with commas or new lines.';
    $('recap').textContent = !planning
      ? `${n} recipient${n === 1 ? '' : 's'} · One-time purchase. Review the wallet charge before confirming.`
      : `${n} number${n === 1 ? '' : 's'} × ${r} run${r === 1 ? '' : 's'} · ${n * r} deliveries\n${frequency() === 'monthly' ? 'Short months use the last day. ' : ''}Review the live wallet charge before confirming.`;
  }
  async function offers() {
    const rev = ++fetching,
      plan = $('plan'),
      data = $('kind').value === 'data';
    $('planBox').hidden = !data;
    plan.required = data;
    plan.disabled = !data;
    $('moneyBox').hidden = data;
    $('amount').disabled = data;
    $('amount').required = !data;
    plan.replaceChildren(new Option('Loading plans…', ''));
    if (!data) return;
    try {
      const n = $('net').selectedIndex + 1,
        d = await (await fetch('/api/247/plans?network_id=' + n, { cache: 'no-store' })).json();
      if (rev !== fetching) return;
      if (!d.success) throw Error();
      plan.replaceChildren(
        new Option(d.data.length ? 'Choose a plan' : 'No active plans', ''),
        ...d.data.map(
          (x) =>
            new Option(
              [money(x.user_price), x.name, x.validity, x.provider].filter(Boolean).join(' · '),
              x.data_plan,
            ),
        ),
      );
    } catch {
      if (rev === fetching) plan.replaceChildren(new Option('Unavailable · reload', ''));
    }
  }
  $('kind').onchange = $('net').onchange = offers;
  $('composer').oninput = update;
  $('clean').onclick = () => {
    $('phones').value = [...new Set(numbers())].join('\n');
    update();
  };
  $('import').onclick = () => $('file').click();
  $('file').onchange = async () => {
    const f = $('file').files[0];
    if (!f) return;
    if (f.size > 32768) return report('Use a small text or CSV file with one phone column.', true);
    $('phones').value = (await f.text()).replace(/^\s*(phone|mobile|number)\s*\n/i, '').trim();
    $('file').value = '';
    update();
  };
  function schedule() {
    if (!planning) return update();
    for (const [id, visible] of [
      ['date', true],
      ['runs', frequency() !== 'once'],
    ]) {
      $(id + 'Box').hidden = !visible;
      $(id).disabled = !visible;
      $(id).required = visible;
    }
    update();
  }
  if (planning) $('repeat').onchange = schedule;
  function ask(b, label, content, action) {
    current = { b, action };
    $('summary').replaceChildren(...content);
    $('confirm').textContent = label;
    $('pin').value = '';
    $('alert').textContent = '';
    dialog.showModal();
  }
  $('composer').onsubmit = async (ev) => {
    ev.preventDefault();
    if (busy) return;
    const a = numbers();
    if (
      !a.length ||
      a.length > 50 ||
      a.some((p) => !/^0[789]\d{9}$/.test(p)) ||
      a.length !== new Set(a).size
    )
      return report('Enter 1–50 valid numbers. Remove duplicates before review.', true);
    const id = (planning ? 'sched_' : 'bulk_') + crypto.randomUUID(),
      b = {
        request_id: id,
        kind: $('kind').value,
        network: $('net').value,
        amount: Number($('amount').value),
        data_plan: Number($('plan').value),
        phones: a,
        repeat: frequency(),
        runs: !planning || $('runs').disabled ? 1 : Number($('runs').value),
        start: !planning || $('date').disabled ? null : $('date').value,
      };
    report('');
    busy = true;
    $('review').disabled = true;
    try {
      const r = await api('/quote', b);
      if (location.hash === '#history') return;
      ask(
        { ...b, quote: r.quote },
        'Authorise ' + money(r.total),
        [
          el('h2', 'Review your delivery'),
          el('strong', `${r.product} · ${b.network.toUpperCase()}`),
          el(
            'div',
            !planning
              ? `${a.length} × ${money(r.unit_price)} = ${money(r.total)}\nSend immediately after approval.`
              : `${a.length} × ${money(r.unit_price)} = ${money(r.per_run)} per run\n${r.runs} run(s) · ${b.repeat}\nFirst: ${date(r.first)}${r.runs > 1 ? '\nLast: ' + date(r.last) : ''}\nMaximum total: ${money(r.total)}`,
            'd-note',
          ),
          el('div', a.join(' · '), 'd-receipt'),
          el(
            'p',
            planning
              ? 'You authorise each debit when due. Cancel future deliveries in My schedules.'
              : 'Check every number and network. Payments start immediately and cannot be recalled.',
            'd-light',
          ),
        ],
        '',
      );
    } catch (e) {
      report(e.message, true);
    } finally {
      busy = false;
      $('review').disabled = false;
    }
  };
  $('back').onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  $('approval').onsubmit = async (ev) => {
    ev.preventDefault();
    if (busy) return;
    busy = true;
    $('back').disabled = $('confirm').disabled = true;
    const { b, action } = current,
      pin = $('pin').value;
    $('pin').value = '';
    $('alert').textContent = 'Confirming…';
    try {
      const r = await api(action, { ...b, pin });
      dialog.close();
      if (!action) {
        lastRequest = b.request_id;
        active = r.id;
        historyPage = 1;
        $('composer').reset();
        offers();
        schedule();
      }
      if (location.hash !== '#history') location.hash = 'history';
      else history();
      report(
        action
          ? `${r.cancelled} unsent deliveries cancelled.`
          : `${planning ? 'Schedule saved.' : 'Queued, not yet delivered.'} Track each number below. Reference: ${lastRequest}`,
      );
    } catch (e) {
      if (e.known) $('alert').textContent = e.message;
      else {
        $('alert').textContent =
          `Confirmation unavailable. Check history before retrying. ${b.request_id || ''}`;
        $('back').textContent = 'Check history';
        $('back').onclick = () => {
          dialog.close();
          location.hash = 'history';
          history();
          $('back').textContent = 'Back';
          $('back').onclick = () => dialog.close();
        };
      }
    } finally {
      busy = false;
      $('back').disabled = $('confirm').disabled = false;
    }
  };
  async function detail(d, slot) {
    slot.textContent = 'Loading deliveries…';
    try {
      const { items, batch } = await api('/' + d.id);
      const list = box('d-list');
      for (const row of items) {
        list.append(
          box(
            'd-item',
            box(
              'd-line',
              el('strong', row.phone),
              el(
                'span',
                row.state,
                'd-pill ' +
                  (['skipped', 'pending', 'review', 'refunded'].includes(row.state) ? 'd-warn' : ''),
              ),
            ),
            el(
              'small',
              `Run ${row.run} · ${date(row.due)} · ${row.reason?.replaceAll('_', ' ') || 'Scheduled'}`,
            ),
            el('small', row.item_id),
          ),
        );
      }
      slot.replaceChildren(el('small', d.id), list);
      if (batch.scheduled)
        slot.append(
          btn('Cancel unsent deliveries', () =>
            ask(
              {},
              'Cancel remaining',
              [
                el('h2', planning ? 'Cancel this schedule?' : 'Cancel unsent purchases?'),
                el(
                  'p',
                  `${batch.scheduled} deliveries are still scheduled. Payments already started cannot be cancelled.`,
                ),
              ],
              '/' + d.id + '/cancel',
            ),
          ),
        );
    } catch (e) {
      slot.textContent = 'Could not load the breakdown. Please refresh.';
    }
  }
  async function history() {
    const v = ++version;
    try {
      const a = await api('?page=' + historyPage);
      if (v !== version) return;
      $('orders').replaceChildren();
      if (!a.items.length) $('orders').append(el('p', 'No deliveries here yet.'));
      for (const d of a.items) {
        const entry = el('details'),
          title = el('summary'),
          slot = el('div');
        title.append(
          el('strong', `${d.product} · ${d.channel.toUpperCase()}${planning ? ' · ' + d.repeat : ''}`),
          box(
            'd-line',
            el(
              'small',
              `${d.delivered}/${d.total} delivered · ${d.scheduled} ${planning ? 'scheduled' : 'queued'} · ${d.pending} checking · ${d.skipped} skipped · ${d.refunded} refunded · ${d.total - d.delivered - d.scheduled - d.pending - d.skipped - d.refunded} cancelled`,
            ),
          ),
          el(
            'small',
            `${d.next_run ? 'Next: ' + date(d.next_run) : 'Created: ' + date(d.created)} · ${d.request_id}`,
          ),
        );
        entry.append(title, slot);
        entry.ontoggle = () => {
          if (!entry.isConnected) return;
          if (entry.open) {
            active = d.id;
            detail(d, slot);
          } else if (active === d.id) active = '';
        };
        if (active === d.id) entry.open = true;
        $('orders').append(entry);
      }
      $('pages').replaceChildren();
      if (historyPage > 1)
        $('pages').append(
          btn('Previous', () => {
            historyPage--;
            history();
          }),
        );
      if (a.more)
        $('pages').append(
          btn('Next', () => {
            historyPage++;
            history();
          }),
        );
    } catch {
      report('Could not load history. Refresh before paying again.', true);
    }
  }
  function page() {
    const h = location.hash === '#history';
    $('composer').hidden = h;
    $('history').hidden = !h;
    $('historyTab').toggleAttribute('aria-current', h);
    $('createTab').toggleAttribute('aria-current', !h);
    if (h) history();
    else report('');
  }
  $('reload').onclick = history;
  window.onhashchange = page;
  offers();
  schedule();
  page();
  setInterval(() => {
    if (
      !document.hidden &&
      !dialog.open &&
      location.hash === '#history' &&
      !document.querySelector('#orders details[open]')
    )
      history();
  }, 20000);
})();
