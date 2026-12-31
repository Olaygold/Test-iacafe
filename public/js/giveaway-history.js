(() => {
  'use strict';
  const {
    make,
    group,
    btn,
    link,
    dialog,
    money,
    summary,
    note,
    toast,
    confirm,
    copy,
  } = Atlas;
  const $ = (id) => document.getElementById(id),
    { draft, render } = window.giftComposer;
  const label = (t) => make('strong', '', t),
    small = (t) => make('small', 'a-muted', t),
    pill = (t) => make('span', 'a-pill', t),
    row = (...x) => group('a-row', ...x),
    stack = (...x) => group('a-stack', ...x),
    card = (...x) => group('a-card a-stack', ...x),
    actions = (...x) => group('a-actions', ...x);
  const cost = (k) => money(k / 100),
    date = (x) =>
      new Date(x).toLocaleString('en-NG', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Lagos',
      });
  let serial = 0,
    page = 0,
    nonce,
    signature;
  const explain = (t, tone = 'error') => {
    const m = $('feedback');
    m.hidden = false;
    m.replaceChildren(note(t, tone));
    m.scrollIntoView({ block: 'nearest' });
  };
  function pane(key, tab = key) {
    serial++;
    for (const k of ['create', 'mine', 'join', 'manage'])
      $(k).hidden = k !== key;
    for (const n of $('hub').children)
      n.setAttribute('aria-pressed', String(n.dataset.pane === tab));
    $('feedback').hidden = true;
  }
  async function api(path, body) {
    const r = await fetch('/api/giveaways/' + path, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-IA-Gift': '2',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) {
      location.assign(
        '/login?returnUrl=' +
          encodeURIComponent(location.pathname + location.search),
      );
      throw Error('Please sign in.');
    }
    const j = await r.json().catch(() => null);
    if (!j)
      throw Error(
        `HTTP ${r.status}: expected a JSON response. Check the website deployment.`,
      );
    if (path === 'options' && r.status === 404)
      throw Error(
        'Settings endpoint not found (404). Check the server deployment.',
      );
    if (body && path.startsWith('send/') && r.status >= 500)
      throw Error(
        'Delivery is unconfirmed. Close this window and refresh before taking any other action.',
      );
    if (!r.ok)
      throw Error(
        j.message || j.msg || 'Request not confirmed. Refresh to check status.',
      );
    if (body && path.startsWith('send/')) return;
    if (!j.success)
      throw Error('Giveaway update unavailable. Check your connection.');
    return j.data;
  }
  function pinBox(title, description, content, action, job) {
    const input = make('input');
    Object.assign(input, {
      type: 'password',
      inputMode: 'numeric',
      maxLength: 4,
      required: true,
      pattern: '[0-9]{4}',
      autocomplete: 'off',
      placeholder: '4 digits',
    });
    dialog({
      title,
      description,
      content: stack(
        content,
        group('a-field', make('span', '', 'Transaction PIN'), input),
      ),
      action,
      submit: async (d) => {
        try {
          await job(input.value);
          d.el.close();
        } catch (e) {
          input.value = '';
          d.error(e.message + ' Check status before retrying.');
        }
      },
    });
  }
  let policy;
  const manualText = $('payInfo').textContent;
  function mode() {
    const automatic = $('delivery').value === 'auto';
    $('device').disabled = automatic || !!policy?.forceDevice;
    if ($('device').disabled) $('device').value = '1';
    $('payMode').textContent = automatic ? 'Prepaid' : 'Pay per approval';
    $('payInfo').textContent = automatic
      ? 'The full amount leaves your wallet at publication. First valid submission locks the slot. Airtime retries only after a clear non-delivery. Unused funds return on stop, cancellation or expiry. Pending deliveries remain held.'
      : manualText;
    $('publish').textContent = automatic
      ? 'Review & reserve'
      : 'Publish giveaway';
    $('policyInfo').textContent = policy?.allowAuto
      ? 'Automatic limit: ' +
        cost(policy.max) +
        ' per giveaway. First eligible claim gets the slot.'
      : 'Automatic delivery is off. Contact the site admin to enable it.';
  }
  $('delivery').onchange = mode;
  const retryOptions = btn('Retry settings', loadOptions, 'line');
  $('policyInfo').after(retryOptions);
  async function loadOptions() {
    retryOptions.hidden = true;
    $('publish').disabled = true;
    $('policyInfo').textContent = 'Checking settings…';
    try {
      const p = await api('options');
      if (
        !p ||
        typeof p.allowAuto !== 'boolean' ||
        typeof p.forceDevice !== 'boolean' ||
        !Number.isSafeInteger(p.max)
      )
        throw Error('Unexpected settings format. Verify the server version.');
      policy = p;
      $('delivery').options[1].disabled = !p.allowAuto;
      mode();
      $('publish').disabled = false;
      $('publishNote').textContent = '';
    } catch (e) {
      policy = null;
      $('policyInfo').textContent =
        e.message || 'Settings could not be loaded.';
      $('publishNote').textContent =
        'Publishing is disabled until settings load. Retry settings above.';
      retryOptions.hidden = false;
    }
  }
  loadOptions();
  $('publish').onclick = () => {
    const name = $('nameGift'),
      title = name.value.trim(),
      hours = Number($('duration').value);
    if (title.length < 2) {
      name.focus();
      $('publishNote').textContent = 'Enter a giveaway title first.';
      return;
    }
    if (!draft.length) {
      $('publishNote').textContent =
        'Select a plan or airtime and tap Add prize first.';
      return;
    }
    const groups = draft.map(({ network, kind, plan, amount, qty, price }) => ({
      network,
      kind,
      plan,
      amount,
      qty,
      price,
    }));
    const guests = $('audience').value === 'everyone';
    const automatic = $('delivery').value === 'auto',
      device = $('device').value === '1',
      authorisedKobo = draft.reduce((n, x) => n + x.sum, 0);
    if (!policy) {
      $('publishNote').textContent =
        'Refresh to load settings before publishing.';
      return;
    }
    if (automatic && (!policy.allowAuto || authorisedKobo > policy.max)) {
      $('publishNote').textContent =
        'Above the automatic limit. Reduce the prizes or select manual.';
      return;
    }
    const key = JSON.stringify([
      title,
      hours,
      groups,
      guests,
      automatic,
      device,
    ]);
    if (key !== signature) {
      signature = key;
      nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('');
    }
    pinBox(
      'Publish giveaway',
      automatic
        ? 'Reserve the full amount now and authorise automatic delivery, without further PINs.' +
            (guests
              ? ' Guests can claim without SMS verification. Browser limits do not guarantee unique people.'
              : '')
        : 'No debit now. You approve and pay for each prize separately.',
      summary([
        ['Title', title],
        ['Duration', hours + ' hours'],
        ['Entry', guests ? 'Anyone with link' : 'Members only'],
        ['Prize slots', $('slots').textContent],
        ['Device limit', device ? 'On' : 'Off'],
        [
          automatic ? 'Debit now' : 'Estimated cost',
          $('total').textContent,
          true,
        ],
      ]),
      automatic ? 'Reserve & publish' : 'Publish now',
      async (pin) => {
        const result = await api('publish', {
          title,
          hours,
          groups,
          guests,
          automatic,
          device,
          authorisedKobo,
          reserveConfirmed: automatic,
          nonce,
          pin,
        });
        draft.length = 0;
        render();
        name.value = '';
        signature = null;
        $('added').textContent = $('publishNote').textContent = '';
        await show(result.code);
        toast('Giveaway published', 'success');
      },
    );
  };
  async function historyList() {
    pane('mine');
    const stamp = serial,
      box = $('gift-history');
    box.textContent = 'Loading giveaways…';
    try {
      const rows = await api('mine?page=' + page);
      if (stamp !== serial) return;
      box.replaceChildren();
      if (!rows.length) box.append(small('No more hosted giveaways.'));
      for (const g of rows) {
        const item = stack(
          row(label(g.title), pill(g.status)),
          small(`${g.requests} requests · ${g.slots} slots · ${date(g.ends)}`),
        );
        item.append(
          g.active
            ? btn('Manage giveaway', () => show(g.code), 'line')
            : small('Earlier version · read only'),
        );
        box.append(item);
      }
      const controls = actions();
      if (page)
        controls.append(
          btn(
            'Previous',
            () => {
              page--;
              historyList();
            },
            'line',
          ),
        );
      if (rows.length === 20)
        controls.append(
          btn(
            'Next',
            () => {
              page++;
              historyList();
            },
            'line',
          ),
        );
      box.append(controls);
    } catch (e) {
      if (stamp === serial) box.textContent = e.message;
    }
  }
  $('gift-refresh').onclick = historyList;
  for (const b of $('hub').children)
    b.onclick = () => {
      history.replaceState(null, '', '/giveaways');
      if (b.dataset.pane === 'mine') {
        page = 0;
        historyList();
      } else pane(b.dataset.pane);
    };
  $('openGift').onclick = () => {
    let v = $('invite').value.trim();
    try {
      v = new URL(v).searchParams.get('code') || '';
    } catch {}
    show(v);
  };
  let refreshTimer;
  async function show(code, poll = 0, snapshot = null) {
    clearTimeout(refreshTimer);
    const scroll = window.scrollY;
    if (!/^[0-9a-f]{32}$/.test(code)) {
      pane('join');
      return explain('Enter the full invitation code or link.');
    }
    pane('manage', 'mine');
    const stamp = serial,
      box = $('manage');
    if (!snapshot) box.textContent = 'Loading giveaway…';
    const url = location.origin + '/giveaways?code=' + code;
    history.replaceState(null, '', url);
    try {
      const g = snapshot || (await api('view/' + code));
      if (stamp !== serial) return;
      pane('manage', g.owner ? 'mine' : 'join');
      box.replaceChildren();
      const open = g.status === 'Open',
        ongoing = open || g.status === 'Paused';
      const top = card(
        row(make('h2', '', g.title), pill(g.status)),
        small('Ends ' + date(g.ends) + ' · Lagos time'),
        btn('Refresh status', () => show(code), 'line'),
      );
      box.append(top);
      async function change(action, id) {
        const messages = {
          allowGuests:
            'Anyone with this invitation can request a prize without signing in. Guest phone ownership is not verified.',
          membersOnly:
            'Require sign-in for new requests. Existing guest requests will be retained.',
          pause:
            'New requests and approvals will pause. The expiry time does not change.',
          resume: 'Requests and approvals will reopen until expiry.',
          cancel:
            'Permanently cancel this giveaway. Any unused reserve will be returned.',
          stop: 'Close all unanswered requests. Purchases already submitted will continue. You cannot reopen this giveaway.',
          decline:
            'Decline this request and release its slot. This person cannot enter again.',
        };
        if (
          !(await confirm(
            messages[action],
            action === 'allowGuests'
              ? 'Allow guest requests?'
              : action === 'membersOnly'
                ? 'Switch to members only?'
                : action[0].toUpperCase() +
                  action.slice(1) +
                  (action === 'decline' ? ' request' : ' giveaway'),
          ))
        )
          return;
        try {
          await api('manage/' + code, { action, id });
          await show(code);
        } catch (e) {
          explain(e.message);
        }
      }
      if (g.owner) {
        const sent = g.requests.filter((r) => r.status === 'Delivered').length;
        top.append(
          summary([
            ['Delivery', g.automatic ? 'Automatic' : 'Manual'],
            ['One per browser', g.device ? 'On' : 'Off'],
            ['Requests', g.requests.length],
            ['Delivered', sent],
            ['Estimated cost of all prizes', cost(g.total)],
          ]),
        );
        if (g.reserve)
          top.append(
            small('Reserve reference'),
            (() => {
              const i = make('input');
              i.readOnly = true;
              i.value = g.reserve.reserve_ref;
              i.onclick = () => i.select();
              return i;
            })(),
            summary([
              ['Reserved at publication', cost(g.reserve.total)],
              ['Unused', cost(g.reserve.available)],
              ['Sent or pending', cost(g.reserve.allocated)],
              ['Returned', cost(g.reserve.returned)],
            ]),
          );
        if (ongoing) {
          const field = make('input');
          field.readOnly = true;
          field.value = url;
          field.onclick = () => field.select();
          top.append(
            group('a-field', small('Invitation link'), field),
            actions(
              btn('Copy link', () => copy(url)),
              link('QR code', '/qr#' + encodeURIComponent(url), 'a-btn line'),
            ),
          );
          top.append(
            small(
              g.guests
                ? 'Anyone with the link can join without signing in.'
                : 'Only signed-in members can request prizes.',
            ),
            g.automatic && !g.guestAutoConsent
              ? small('Guest access was not funded.')
              : btn(
                  g.guests ? 'Require sign-in' : 'Allow guests',
                  () => change(g.guests ? 'membersOnly' : 'allowGuests'),
                  'line',
                ),
          );
          const c = actions(
            btn(
              open ? 'Pause' : 'Resume',
              () => change(open ? 'pause' : 'resume'),
              'line',
            ),
            btn('Stop', () => change('stop'), 'line'),
          );
          if (g.canCancel)
            c.append(btn('Cancel giveaway', () => change('cancel'), 'danger'));
          top.append(c);
        }
      } else
        top.append(
          note(
            'Choose a prize for your registered number ' +
              g.phone +
              '. Check your network. ' +
              (g.automatic
                ? 'Automatic delivery: your selection goes directly to the provider.'
                : 'The host must approve and pay.') +
              ' You will not be charged. Keep this link for status.',
          ),
        );
      if (g.device && !g.owner)
        top.append(
          small(
            'One entry per browser for this giveaway. A cookie is used to enforce the limit.',
          ),
        );
      if (!open)
        top.append(
          small(
            g.status === 'Paused'
              ? 'Requests and approvals are paused. The expiry clock is still running.'
              : 'This giveaway is no longer accepting requests.',
          ),
        );
      const options = card(make('h2', '', 'Prizes'));
      g.groups.forEach((p, index) => {
        const item = stack(
          label(p.title),
          small(`${p.left} of ${p.qty} slots available`),
        );
        if (!g.owner && open && !g.requests.length && p.left > 0)
          item.append(
            btn(g.automatic ? 'Claim prize' : 'Request prize', async () => {
              if (
                !(await confirm(
                  g.automatic
                    ? `Send ${p.title} to ${g.phone} now? This cannot be undone.`
                    : `Request ${p.title} for ${g.phone}? One request per account and phone. This does not guarantee a prize.`,
                  'Send request',
                ))
              )
                return;
              const pending = make(
                'p',
                '',
                g.automatic
                  ? 'Sending your prize. Waiting for the provider response…'
                  : 'Sending your request…',
              );
              pending.setAttribute('role', 'status');
              options.replaceChildren(pending);
              const token = serial;
              try {
                const receipt = await api('join/' + code, { index });
                if (token !== serial) return;
                pending.textContent = receipt?.status || 'Request sent to host';
                await show(code);
                if (!g.automatic) toast('Request sent to host', 'success');
                else if (receipt?.status)
                  toast(receipt.status, receipt.delivered ? 'success' : 'info');
              } catch (e) {
                if (token === serial) {
                  await show(code);
                  explain(
                    e.message +
                      ' Check the saved status before submitting again.',
                  );
                }
              }
            }),
          );
        options.append(item);
      });
      box.append(options);
      const entries = card(
        make('h2', '', g.owner ? 'Participant requests' : 'My request'),
      );
      box.append(entries);
      if (!g.requests.length)
        entries.append(
          small(
            g.owner
              ? 'Share the invitation link and refresh to see requests.'
              : 'No request submitted.',
          ),
        );
      for (const r of g.requests) {
        const p = g.groups[r.index];
        const item = stack(
          row(label(r.guest ? 'Guest · ' + r.phone : r.phone), pill(r.status)),
          label(p.title),
          small(date(r.at)),
        );
        if (r.guest) item.append(small('Guest number · not verified by SMS'));
        if (r.ref) {
          const ref = make('input');
          ref.readOnly = true;
          ref.value = r.ref;
          item.append(group('a-field', small('Transaction reference'), ref));
        }
        if (
          [
            'Slot locked',
            'Sending airtime',
            'Retry scheduled',
            'Checking delivery',
            'Provider pending',
            'Provider timed out',
            'Connection interrupted',
            'No final provider result',
            'Unreadable provider reply',
            'Receipt mismatch',
            'Delivery not verified',
            'Check airtime received',
            'Provider returned HTTP 404',
            'Delivery paused',
            'Conflicting provider reply',
          ].includes(r.status)
        )
          item.append(
            small(
              r.status === 'Retry scheduled'
                ? 'Slot held. Retrying automatically. Do not submit again.'
                : 'This slot is held for the original recipient. Do not submit again.',
            ),
          );
        if (r.status === 'Processing')
          item.append(small('Waiting for confirmation. Do not send again.'));
        if (g.owner && !g.automatic && open && r.status === 'Requested')
          item.append(
            actions(
              btn('Approve & send', () =>
                pinBox(
                  'Approve prize',
                  r.guest
                    ? 'Unverified guest number. Confirm only if you recognise this request. Your wallet will be charged.'
                    : 'This is a real purchase from your wallet. Do not pay twice.',
                  summary([
                    ['Recipient', r.phone],
                    ['Prize', p.title],
                    ['Wallet debit', cost(p.price), true],
                  ]),
                  'Pay & send',
                  async (pin) => {
                    await api('send/' + code, {
                      id: r.id,
                      price: p.price,
                      pin,
                    });
                    await show(code);
                    toast('Check the request status below.');
                  },
                ),
              ),
              btn('Decline', () => change('decline', r.id), 'line'),
            ),
          );
        entries.append(item);
      }
      // Refresh automatic host results without submitting another purchase.
      if (
        g.owner &&
        g.automatic &&
        poll < 40 &&
        ((open && g.groups.some((x) => x.left > 0)) ||
          g.requests.some((x) =>
            [
              'Slot locked',
              'Retry scheduled',
              'Sending airtime',
              'Checking delivery',
              'Processing',
            ].includes(x.status),
          ))
      ) {
        const token = serial;
        const canUpdate = () =>
          token === serial &&
          !document.hidden &&
          !document.querySelector('dialog[open]') &&
          !box.contains(document.activeElement);
        let ticks = poll;
        const update = async () => {
          if (token !== serial || ++ticks > 40) return;
          if (canUpdate()) {
            try {
              const next = await api('view/' + code);
              if (
                canUpdate() &&
                next.owner &&
                JSON.stringify(next) !== JSON.stringify(g)
              )
                return show(code, ticks, next);
            } catch {
              /* Keep the last confirmed receipt visible. */
            }
          }
          if (token === serial) refreshTimer = setTimeout(update, 9000);
        };
        refreshTimer = setTimeout(update, 5000);
      }
      if (
        !g.owner &&
        g.automatic &&
        poll < 25 &&
        g.requests.some((r) =>
          [
            'Slot locked',
            'Retry scheduled',
            'Sending airtime',
            'Checking delivery',
            'Processing',
          ].includes(r.status),
        )
      ) {
        const token = serial;
        refreshTimer = setTimeout(
          () => {
            if (token === serial && !document.querySelector('dialog[open]'))
              show(code, poll + 1);
          },
          poll < 5 ? 4000 : 12000,
        );
      }
      window.scrollTo(0, poll ? scroll : 0);
    } catch (e) {
      if (stamp === serial)
        box.replaceChildren(
          note(e.message, 'error'),
          btn('Retry', () => show(code), 'line'),
        );
    }
  }
  const code = new URLSearchParams(location.search).get('code');
  if (code) show(code);
  else pane('create');
})();
