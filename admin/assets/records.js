(() => {
  const {
    $,
    all,
    root,
    page,
    esc: e,
    i,
    api,
    date,
    num,
    money,
    cap,
    enc,
    params,
    badge,
    field: f,
    facts,
    dialog,
    form,
    confirmAction: confirm,
    toast,
    error,
    heading,
    exportRows,
    link,
    me,
  } = Studio;
  const val = (x) => e(x ?? '—'),
    yn = (b) => (b ? 'Yes' : 'No'),
    yes = [
      ['', 'Any'],
      ['true', 'Yes'],
      ['false', 'No'],
    ],
    person = (x) =>
      `<div class="person"><span class="avatar">${e(
        (x.full_name || x.uid || '–')
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((x) => x[0])
          .join('')
          .toUpperCase(),
      )}</span><div><b>${val(x.full_name || x.uid)}</b><small>${val(x.uid)}</small></div></div>`,
    customer = (uid) => `<a href="/admin/user?uid=${enc(uid)}" class="textlink">${val(uid)}</a>`,
    sub = (v, n) => `${val(v)}<small>${val(n)}</small>`,
    status = (t) => badge(t.status),
    dates = (t) => date(t.created_at),
    active = (t) => badge(t.active ? 'Active' : 'Disabled'),
    isTx = ['pending-transactions', 'transactions'].includes(page),
    pending = page === 'pending-transactions',
    reason = f('reason', 'Reason', 'textarea', '', 'required minlength="5" maxlength="250"'),
    tab = params.get('tab'),
    pick = (a, b) => `<a class="action" href="${a}">${b}</a>`,
    tabs = (arr) =>
      `<nav class="seg">${arr.map(([k, label]) => `<a href="${k}" class="${location.pathname + location.search === k || (!tab && location.pathname === k) ? 'on' : ''}">${label}</a>`).join('')}</nav>`;
  let cols,
    path,
    extra = '',
    title = me.name,
    desc = '',
    fields = [],
    rows = [],
    seq = 0,
    current = 1,
    size = 20,
    mode = page,
    filters = {},
    sorts = ['created_at', 'uid'],
    openItem = generic,
    buttons = '',
    search = 'Search by name, email or ID';
  function show(html) {
    root.insertAdjacentHTML('beforeend', html);
  }
  async function doAction(path, body, method, done) {
    const j = await api(path, body, method);
    toast(j.msg || 'Changes saved');
    if (done) done(j);
    load();
    return j;
  }
  function customerDrawer(uid) {
    let d = dialog('Customer profile', '<div class="stack">Loading customer…</div>', 'drawer'),
      box = d.querySelector('.stack');
    async function update() {
      try {
        const result = await api('users/' + enc(uid)),
          u = result.user,
          c = result.counts || {},
          path = 'users/' + enc(uid);
        box.innerHTML = `<div class="spread">${person(u)}${badge(u.is_locked ? 'Locked' : u.is_verified ? 'Verified' : 'Unverified')}</div><div class="panel spread"><div><small>Wallet balance</small><h2>${money(u.balance)}</h2></div><button class="primary" id="adjust">${i('wallet')}Adjust wallet</button></div><div class="flex"><button id="editUser">${i('pencil', 16)}Edit details</button><button id="lockUser">${i('lock-keyhole', 16)}${u.is_locked ? 'Unlock' : 'Lock'}</button><button id="resetUser">Reset password</button></div>${facts({ Email: u.email, Phone: u.phone, 'Phone locked': yn(u.phone_locked), Verified: yn(u.is_verified), 'API discount': (u.api_discount_percent ?? 0) + '%', 'Customer admin flag': yn(u.is_admin), 'Joined (WAT)': date(u.created_at), 'Customers invited': c.referrals?.invited })}<div class="flex">${[
          ['api-keys', 'API keys', c.apiKeys],
          ['webhooks', 'Webhooks', c.webhooks],
          ['virtual-accounts', 'Accounts', c.virtualAccounts],
          ['terms', 'Terms', ''],
        ]
          .map(([k, l, n]) => pick('/admin/' + k + '?uid=' + enc(uid), l + ' ' + e(n)))
          .join(
            '',
          )}</div><div class="spread"><h2>Recent activity</h2><a class="textlink" href="/admin/transactions?uid=${enc(uid)}">All transactions ${i('arrow-right', 15)}</a></div><div>${(result.recentTransactions || []).map((t) => `<a class="item spread" href="/admin/transactions?id=${enc(t.id)}"><div><b>${val(t.product || cap(t.type))}</b><small>${dates(t)}</small></div><b>${money(t.amount_charged ?? t.amount)}</b>${status(t)}</a>`).join('') || '<p>No transactions yet.</p>'}</div>`;
        const save = async (body) => doAction(path, body, 'PATCH', update);
        $('editUser').onclick = () =>
          form(
            'Edit customer',
            `<p>${val(u.uid)} · ${val(u.email)}</p>${f('full_name', 'Full name', 'text', u.full_name, 'required maxlength="120"')}${f('phone', 'Phone', 'tel', u.phone, 'required maxlength="24"')}<div class="fields">${f('is_verified', 'Verified', yes.slice(1), !!u.is_verified)}${f('phone_locked', 'Phone locked', yes.slice(1), !!u.phone_locked)}</div>${f('api_discount_percent', 'API discount (%)', 'number', u.api_discount_percent ?? 0, 'min="0" max="100" step="0.01" required')}`,
            'Save changes',
            async (v) => {
              for (const k of ['is_verified', 'phone_locked']) v[k] = v[k] === 'true';
              v.api_discount_percent = +v.api_discount_percent;
              v.full_name = v.full_name.trim();
              v.phone = v.phone.trim();
              if (!v.full_name || !v.phone) throw Error('Enter a name and phone.');
              const changed = Object.fromEntries(
                Object.entries(v).filter(
                  ([k, x]) => String(x) !== String(u[k] ?? (k === 'api_discount_percent' ? 0 : '')),
                ),
              );
              if (!Object.keys(changed).length) throw Error('No changes to save.');
              await save(changed);
            },
          );
        $('lockUser').onclick = () =>
          confirm(
            (u.is_locked ? 'Unlock' : 'Lock') + ' customer?',
            `Change the access flag for ${u.full_name} (${u.uid}). Existing sessions are managed separately.`,
            () => save({ is_locked: !u.is_locked }),
          );
        $('adjust').onclick = () =>
          form(
            'Adjust wallet',
            `<p>${val(u.full_name)} · ${val(u.uid)} · ${money(u.balance)}</p>${f(
              'direction',
              'Operation',
              [
                ['credit', 'Credit wallet'],
                ['debit', 'Debit wallet'],
              ],
            )}${f('amount', 'Amount (₦)', 'number', '', 'step="0.01" min="0.01" required')}${reason}`,
            'Review adjustment',
            (v, _, edit) => {
              confirm(
                'Confirm wallet change',
                `${cap(v.direction)} ${money(v.amount)} · ${u.full_name} (${u.uid}). ${v.reason}. This changes real funds.`,
                async () => {
                  const r = await api(path + '/adjust-balance', { ...v, amount: +v.amount });
                  edit.close();
                  dialog(
                    'Adjustment recorded',
                    facts({ Before: money(r.before), After: money(r.after), Reference: r.request_id }),
                  );
                  update();
                  load();
                },
                'Apply adjustment',
              );
              return false;
            },
          );
        $('resetUser').onclick = () =>
          confirm(
            'Generate a reset token?',
            `Replace any previous token for ${u.email}. The token is private and expires in 15 minutes. No email is sent.`,
            async () => {
              const r = await api(path + '/reset-password', {});
              dialog(
                'Private password reset',
                facts({ Customer: u.email, Token: r.token, Expires: date(r.expiresAt) }),
              );
            },
          );
      } catch (err) {
        error(box, err, update);
      }
    }
    update();
  }
  const apiOrders = isTx && !pending && tab === 'api';
  const apiMoney = (v) =>
    v != null && /^\d+(?:\.\d+)?$/.test(String(v).trim()) && Number.isFinite(Number(v)) ? money(v) : '—';
  const apiStatus = (t) => status(t) + (t.partial_amount != null ? '<small>Partial refund</small>' : '');
  function renderApiOrder(x, embedded) {
    const info = (obj) => {
      const pairs = Object.entries(obj).filter(([, v]) => v != null && v !== '');
      return pairs.length ? facts(Object.fromEntries(pairs)) : '';
    };
    const cash = x.category === 'airtime_cash';
    const entries = x.wallet_entries
      .map(
        (t) =>
          `<section class="panel"><div class="spread"><b>${t.type.endsWith('_credit') ? 'Credit entry' : 'Debit entry'} · ${apiMoney(t.amount)}</b>${status(t)}</div>${facts({ Before: money(t.balance_before), After: money(t.balance_after), 'Date (WAT)': dates(t) })}</section>`,
      )
      .join('');
    const details = {
      Phone: x.phone,
      Network: x.network,
      'Variation ID': x.variation_id,
      Plan: x.plan_name,
      'Plan code': x.data_plan,
      'SMM order ID': x.smm_order_id,
      ...x.service_details,
    };
    return `<section class="stack" data-api-order><div class="spread"><div><small>API order #${val(x.id)} · ${val(x.product_name)}</small><h1>${apiMoney(cash ? x.amount : x.amount_charged)}</h1><small>${cash ? 'Payout amount' : 'Amount charged'}</small></div><div>${apiStatus(x)}</div></div>
      ${embedded ? '' : '<div class="flex"><button data-copy>Copy request ID</button><button data-read>Refresh details</button></div>'}
      ${facts({ 'Request ID': x.request_id, 'API status': x.status, 'Date (WAT)': dates(x), Category: x.category, 'Service ID': x.service_id, 'Customer ID': x.customer_id })}
      <h2>Provider</h2>${facts({ 'Recorded provider': x.provider, 'Provider request ID': x.provider_request_id })}${info({ 'Receipt request ID': x.receipt_request_id, 'Provider reference': x.provider_reference, 'Provider order ID': x.provider_order_id, 'Provider status': x.provider_status, 'Settlement method': x.settlement })}
      ${info(details) ? '<h2>Service details</h2>' + info(details) : ''}
      <h2>Developer account</h2><div class="spread">${customer(x.uid)}<b>${val(x.full_name)}</b></div>${facts({ Email: x.email, [cash ? 'Payout' : 'Face amount']: apiMoney(x.amount), Discount: money(x.discount), [cash ? 'Conversion fee' : 'Amount charged']: apiMoney(x.amount_charged), 'Initial balance': money(x.initial_balance), 'Final balance': money(x.final_balance) })}
      ${x.refund_reason || x.partial_amount != null ? '<h2>Refund information</h2>' + info({ Reason: x.refund_reason, 'Partial amount': x.partial_amount != null ? apiMoney(x.partial_amount) : null, 'Partial refund (WAT)': x.partial_at ? date(x.partial_at) : null }) : ''}
      <h2>Matching wallet entries</h2>${entries || '<p class="hint">No matching API debit or credit found for this account, category and request ID.</p>'}
      <p class="hint">Stored API details · No live provider check.</p></section>`;
  }
  async function apiDrawer(row) {
    const d = dialog('API transaction details', '<div class="stack">Loading API order…</div>', 'drawer');
    const box = d.querySelector('.stack');
    async function read() {
      try {
        const { order: x } = await api(
          'transactions/developer/detail?' +
            new URLSearchParams({ uid: row.uid, request_id: row.request_id }),
        );
        box.innerHTML = renderApiOrder(x, false);
        box.querySelector('[data-read]').onclick = read;
        box.querySelector('[data-copy]').onclick = async () => {
          try {
            await navigator.clipboard.writeText(x.request_id);
            toast('Request ID copied');
          } catch {
            toast('Select the request ID to copy it.');
          }
        };
      } catch (err) {
        error(box, err, read);
      }
    }
    await read();
  }
  async function txDrawer(id) {
    const d = dialog('Transaction details', '<div class="stack">Loading transaction…</div>', 'drawer'),
      box = d.querySelector('.stack');
    async function update() {
      try {
        const res = await api('transactions/id/' + enc(id)),
          x = res.tx,
          ref = x.request_id,
          open = /pend|process|queue|hold|initiat/i.test(x.status),
          vt1 = /VTU 1|^VTU1$/i.test(x.provider),
          vt3 = /VTU 3|2fast|amaksub/i.test(x.provider);
        const linked = res.api && res.api.uid === x.uid && res.api.request_id === ref;
        const apiSection = linked
          ? renderApiOrder(res.api, true) + '<h2>Selected wallet entry</h2>'
          : /_api_(debit|credit)$/i.test(x.type || '')
            ? `<p class="hint">${res.api_unavailable ? 'Could not load the API order. Retry in API transactions.' : 'No API order matches this account, request ID and category.'}</p>`
            : '';
        const walletSection = linked
          ? facts({
              'Entry type': x.type,
              'Entry status': x.status,
              Amount: money(x.amount),
              'Date (WAT)': dates(x),
              'Balance before': money(x.balance_before),
              'Balance after': money(x.balance_after),
              ...(x.reference || x.transaction_ref
                ? { Reference: x.reference || x.transaction_ref }
                : {}),
              ...(x.order_id ? { 'Order ID': x.order_id } : {}),
              ...(res.api.category === 'epins' ? { 'PIN records': res.epins_count } : {}),
            })
          : `<div class="spread"><div><small>${val(x.product || cap(x.type))}</small><h1>${money(x.amount_charged ?? x.amount)}</h1></div>${status(x)}</div><div class="spread">${customer(x.uid)}<b>${val(x.full_name)}</b></div>${facts({ 'Request ID': ref, 'Date (WAT)': dates(x), Provider: x.provider, Service: x.service_id, Phone: x.phone || x.customer_id, Reference: x.reference || x.transaction_ref, 'Order ID': x.order_id, 'Face amount': money(x.amount), 'Amount charged': money(x.amount_charged), Discount: x.discount, 'Balance before': money(x.balance_before), 'Balance after': money(x.balance_after), Message: x.message, 'PIN records': res.epins_count })}`;
        box.innerHTML = `${apiSection}${walletSection}<div class="flex">${ref ? '<button id="copyRef">Copy request ID</button>' : ''}${open ? `${ref && (vt1 || vt3) ? '<button class="primary" id="verifyTx">Verify provider</button>' : ''}${ref && vt1 ? '<button id="requery">Requery</button>' : ''}<button id="approve">Approve manually</button><button class="danger" id="reject">Reject & refund</button>` : ''}</div>${open ? '<p class="hint">Verify the provider receipt, debit and any existing credits before acting. Provider checks can update the order and move funds.</p>' : ''}`;

        const run = async (route, body) => {
          const r = await api('transactions/' + route, body);
          update();
          load();
          dialog(
            'Transaction response',
            facts({
              Reference: ref,
              Result: r.action || r.status || r.msg,
              Message: r.msg,
              Refund: r.refunded === true ? 'Reported by server' : 'Check ledger',
            }),
          );
        };
        if (ref)
          $('copyRef').onclick = async (ev) => {
            try {
              await navigator.clipboard.writeText(ref);
              ev.target.textContent = 'Copied';
            } catch {
              ev.target.textContent = 'Select the ID above to copy';
            }
          };
        if (open) {
          for (const [key, endpoint] of [
            ['verifyTx', 'auto-verify'],
            ['requery', 'requery'],
          ])
            if ($(key))
              $(key).onclick = () =>
                confirm(
                  'Check provider?',
                  `${ref} · ${x.provider}. The existing endpoint can change status or refund the wallet.`,
                  () => run(enc(ref) + '/' + endpoint, {}),
                );
          for (const [btn, action] of [
            ['approve', 'success'],
            ['reject', 'fail'],
          ])
            $(btn).onclick = () =>
              form(
                action === 'success' ? 'Confirm delivery' : 'Reject and request refund',
                `<p>${val(x.uid)} · ${val(ref || id)} · ${money(x.amount_charged ?? x.amount)}. ${action === 'fail' ? 'Confirm failure and check for prior returns. The server may credit the wallet.' : 'Only approve confirmed delivery.'}</p>${reason}`,
                action === 'success' ? 'Mark successful' : 'Reject & refund',
                (v) => run('id/' + enc(id) + '/manual', { action, reason: v.reason }),
              );
        }
      } catch (err) {
        error(box, err, update);
      }
    }
    update();
  }
  function generic(x) {
    const flags = mode === 'sessions';
    let edit = ['webhooks', 'api-keys'].includes(mode);
    let obj = flags
      ? {
          'Session type': x.raw?.admin ? 'Administrator' : x.user ? 'Customer' : 'Guest',
          'Signed in as': x.raw?.admin?.email || x.user?.email,
          UID: x.user?.uid,
          Expiry: date(x.expire),
        }
      : Object.fromEntries(
          Object.entries(x).filter(
            ([k, v]) =>
              !/(secret|password|token|hash|^sid$|^raw$|^pin$)/i.test(k) &&
              (!v || typeof v !== 'object' || Array.isArray(v)),
          ),
        );
    const d = dialog(
      me.name,
      facts(obj) +
        `<div class="formend" style="margin-top:15px">${x.uid ? customer(x.uid) : ''}${edit ? '<button id="modify" class="primary">Edit</button>' : ''}${flags ? '<button id="endSession" class="danger">End session</button>' : ''}${mode === 'cash' && !['completed', 'rejected'].includes(x.status) ? `${x.matched_sms_id ? '<button id="payCash">Approve</button>' : ''}<button id="rejectCash">Reject</button>` : mode === 'sms' && !x.matched ? '<button id="linkCash">Link sale</button>' : ''}</div>`,
    );
    const finish = () => d.close();
    if (flags)
      $('endSession').onclick = () =>
        confirm(
          'End this session?',
          'The selected session will be signed out. This can include your own session.',
          async () => {
            const r = await api('sessions-admin/' + enc(x.sid), null, 'DELETE');
            if (!r.deleted) throw Error('Session was not found. Refresh the list.');
            finish();
            load();
          },
        );
    if (edit)
      $('modify').onclick = () =>
        form(
          mode === 'webhooks' ? 'Edit webhook' : 'Edit API key',
          (mode === 'webhooks'
            ? f('url', 'HTTPS endpoint', 'url', x.url, 'required pattern="https://.+"') +
              f(
                'events',
                'Events, comma separated',
                'text',
                Array.isArray(x.events) ? x.events.join(', ') : x.events || '',
              ) +
              f('version', 'Version', 'text', x.version, 'required')
            : f('name', 'Key name', 'text', x.name, 'required')) +
            f('active', 'Enabled', yes.slice(1), x.active),
          'Save changes',
          (v) =>
            doAction(
              mode + '/' + enc(x.id),
              {
                ...v,
                active: v.active === 'true',
                ...(v.events !== undefined
                  ? {
                      events: v.events
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }
                  : {}),
              },
              'PATCH',
              finish,
            ),
        );
    if (mode === 'cash')
      for (const [k, a] of [
        ['payCash', 'approve'],
        ['rejectCash', 'reject'],
      ])
        if ($(k))
          $(k).onclick = () =>
            form(
              cap(a) + ' exchange',
              `<p>Sale ${val(x.id)} · ${money(x.payout_amount)} · ${val(x.uid)}</p>${reason}`,
              'Confirm',
              (v) => doAction(path + '/' + a, { id: Number(x.id), reason: v.reason }, 'POST', finish),
            );
    if (mode === 'sms' && $('linkCash'))
      $('linkCash').onclick = () =>
        form(
          'Link SMS to sale',
          f('sale_id', 'Sale ID', 'number', '', 'required min="1"'),
          'Link receipt',
          (v) =>
            doAction(
              '/api/airtime-cash/admin/link',
              { sale_id: +v.sale_id, sms_id: +x.id },
              'POST',
              finish,
            ),
        );
  }
  function table() {
    return `<div class="scroll"><table class="tablecards"><thead><tr>${Object.keys(cols)
      .map((c) => `<th>${c}</th>`)
      .join('')}<th></th></tr></thead><tbody>${rows
      .map(
        (x, j) =>
          `<tr>${Object.entries(cols)
            .map(([k, v]) => `<td data-label="${k}">${typeof v === 'function' ? v(x) : val(x[v])}</td>`)
            .join('')}<td><button data-view="${j}">View ${i('chevron-right', 13)}</button></td></tr>`,
      )
      .join('')}</tbody></table></div>`;
  }
  async function load() {
    if (!$('dataarea')) return;
    const n = ++seq,
      box = $('dataarea');
    box.innerHTML = '<div class="loading">Loading records…</div>';
    $('export').disabled = true;
    try {
      const qs = new URLSearchParams({ ...filters, page: current, pageSize: size });
      if (mode === 'sessions') qs.delete('q');
      if (mode === 'user' && filters.date_to) qs.set('date_to', filters.date_to + 'T23:59:59.999+01:00');
      if (mode === 'sms') qs.set('unmatched', '1');
      const r = await api(path + '?' + qs);
      if (n !== seq) return;
      rows = r.data || [];
      let more = r.total != null && mode !== 'sessions' ? current * size < r.total : rows.length === size;
      if (mode === 'sessions' && filters.q)
        rows = rows.filter((x) =>
          [x.user?.uid, x.user?.email, x.raw?.admin?.email]
            .join(' ')
            .toLowerCase()
            .includes(filters.q.toLowerCase()),
        );
      box.innerHTML =
        (rows.length ? table() : '<div class="empty">No matching records on this page.</div>') +
        `<div class="pager"><span>${mode === 'sessions' || r.total == null ? rows.length + ' on this page' : num(r.total) + ' records'} · Page ${current}</span><div class="flex"><select id="pageSize" aria-label="Rows per page">${[20, 50, 100].map((v) => `<option ${size === v ? 'selected' : ''}>${v}</option>`).join('')}</select><button id="previous" ${current === 1 ? 'disabled' : ''}>Back</button><button id="nextPage" ${more ? '' : 'disabled'}>Next</button></div></div>`;
      all('[data-view]').forEach((b) => (b.onclick = () => openItem(rows[+b.dataset.view])));
      $('previous').onclick = () => {
        current--;
        load();
      };
      $('nextPage').onclick = () => {
        current++;
        load();
      };
      $('pageSize').onchange = () => {
        size = +$('pageSize').value;
        current = 1;
        load();
      };
      $('export').disabled = !rows.length;
    } catch (err) {
      if (n === seq) error(box, err, load);
    }
  }
  function listing() {
    heading(
      title,
      desc,
      buttons + `<button id="export" disabled>${i('download', 16)}Export page</button>`,
    );
    show(
      `${extra}<section class="panel flush"><form id="searchRecords" class="filters pad"><label class="find">${i('search', 17)}<input name="q" type="search" aria-label="Search records" value="${e(params.get('q'))}" placeholder="${e(search)}"></label><button type="button" id="filters">${i('list-filter', 17)}Filters</button><button class="primary">Search</button></form><div class="flex" id="used"></div><div id="dataarea"></div></section>`,
    );
    const apply = () => {
      if (apiOrders)
        all('[data-api-group]').forEach((b) => {
          const on = (filters.group || '') === b.dataset.apiGroup;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
          b.onclick = () => {
            filters.group = b.dataset.apiGroup;
            delete filters.status;
            apply();
          };
        });
      current = 1;
      filters.q = $('searchRecords').elements.q.value.trim();
      filters = Object.fromEntries(Object.entries(filters).filter(([k, v]) => v !== '' && v != null));
      $('used').innerHTML = Object.keys(filters)
        .map(
          (k) =>
            `<button type="button" data-key="${k}">${e(cap(k))}: ${e(filters[k])} ${i('x', 14)}</button>`,
        )
        .join('');
      all('[data-key]', $('used')).forEach(
        (b) =>
          (b.onclick = () => {
            if (b.dataset.key === 'q') $('searchRecords').reset();
            if (b.dataset.key === 'q') $('searchRecords').elements.q.value = '';
            delete filters[b.dataset.key];
            apply();
          }),
      );
      load();
    };
    if (sorts.length)
      fields.push([
        'sort',
        'Order',
        [
          ['', 'Default'],
          ...sorts.flatMap((k) =>
            [
              ['desc', '↓'],
              ['asc', '↑'],
            ].map(([s, v]) => [k + ':' + s, cap(k) + ' ' + v]),
          ),
        ],
      ]);
    for (const [k] of fields) if (params.get(k)) filters[k] = params.get(k);
    $('filters').hidden = !fields.length;
    $('filters').onclick = () =>
      form(
        'Filter records',
        '<div class="fields">' +
          fields.map(([k, l, t]) => f(k, l, t || 'text', filters[k] || '')).join('') +
          '</div>',
        'Apply filters',
        (v) => {
          filters = v;
          apply();
        },
      );
    $('searchRecords').onsubmit = (ev) => {
      ev.preventDefault();
      apply();
    };
    $('export').onclick = () =>
      exportRows(
        rows.map((x) =>
          mode === 'sessions'
            ? { uid: x.user?.uid, email: x.user?.email || x.raw?.admin?.email, expires: x.expire }
            : Object.fromEntries(
                Object.entries(x).filter(
                  ([k]) => !/password|secret|token|hash|^sid$|^raw$|^pin$/i.test(k),
                ),
              ),
        ),
        mode,
      );
    apply();
  }
  async function lookup() {
    const ck = page === 'ck-transactions',
      spin = page === 'spin-chance';
    heading(
      title,
      ck
        ? 'Inspect ClubKonnect history before applying an update.'
        : spin
          ? 'Find a customer to review and adjust their spin chances.'
          : 'Review a Josseyfey data purchase before refunding.',
    );
    show(
      `<section class="panel stack"><form class="filters" id="lookup">${f('ref', spin ? 'Name, email, phone or UID' : 'Request ID', 'search', params.get('q') || '', 'required')}<button class="primary">${i('search')}Search</button></form><div id="lookupResult"></div></section>`,
    );
    let box = $('lookupResult');
    $('lookup').onsubmit = async (ev) => {
      ev.preventDefault();
      let ref = ev.target.elements.ref.value.trim();
      if (!ref) return;
      box.textContent = 'Checking…';
      try {
        if (spin) {
          const a = await api('spin/search?q=' + enc(ref));
          box.innerHTML =
            a.items
              .map(
                (x, j) =>
                  `<div class="spread item">${person(x)}<b>${x.spin_chances} chances</b><button data-spin="${j}">Adjust</button></div>`,
              )
              .join('') || 'No customers found.';
          all('[data-spin]').forEach(
            (b) =>
              (b.onclick = () => {
                const x = a.items[b.dataset.spin];
                form(
                  'Adjust chances',
                  `<p>${val(x.uid)} · ${x.spin_chances} remaining</p>${f('mode', 'Mode', [
                    ['delta', 'Add or subtract'],
                    ['setTo', 'Set total'],
                  ])}${f('v', 'Whole number', 'number', '', 'step="1" required')}`,
                  'Confirm',
                  async (v) => {
                    if (v.mode === 'setTo' && +v.v < 0) throw Error('Enter a positive total or zero.');
                    const r = await api('spin/update', { uid: x.uid, [v.mode]: +v.v });
                    toast('New total: ' + r.now);
                    $('lookup').requestSubmit();
                  },
                );
              }),
          );
          return;
        }
        const a = ck
            ? await api('ck/tx/inspect', { request_id: ref })
            : await api('transactions?request_id=' + enc(ref)),
          x = ck ? a.tx : a.data[0];
        if (!x || (!ck && (Number(a.total) !== 1 || x.provider !== 'JO' || x.type !== 'DATA')))
          throw Error('No unique eligible transaction found.');
        box.innerHTML =
          facts({
            'Request ID': ref,
            Customer: x.uid,
            Amount: money(x.amount),
            Status: x.status,
            Product: x.product,
            'Provider result': ck ? a.status_mapped : x.provider,
            Message: x.message,
          }) +
          (!/success|refunded|completed/i.test(x.status)
            ? `<br><button class="primary" id="act">${ck ? 'Requery & apply' : 'Request refund'}</button>`
            : '');
        if ($('act'))
          $('act').onclick = () =>
            form(
              'Confirm action',
              `<p>${e(ref)} · This action can change the customer wallet. Confirm the provider result and check for prior credits.</p>${ck ? '' : reason}`,
              'Apply',
              async (v) => {
                let r = await api(
                  ck ? 'ck/tx/requery' : 'jossyfey/refund/' + enc(ref),
                  ck ? { request_id: ref } : v,
                );
                box.textContent = r.msg || cap(r.action || r.status_mapped);
              },
            );
      } catch (err) {
        error(box, err);
      }
    };
  }
  function wallet() {
    heading(
      'Wallet management',
      'Record verified deposits and review recent manual funding.',
      pick('/admin/virtual-accounts', 'Virtual accounts'),
    );
    show(
      `<div class="two"><section class="panel stack"><h2>Fund a wallet</h2><form class="filters" id="walletSearch">${f('q', 'Customer name, UID, phone or email', 'search', '', 'required')}<button>${i('search')}Find</button></form><div id="matches"></div></section><section class="panel stack"><div class="spread"><h2>Recent funding</h2><button id="fundRefresh">Refresh</button></div><div id="funded"></div></section></div>`,
    );
    async function history() {
      try {
        const r = await api('manual-funding/recent?limit=25');
        $('funded').innerHTML =
          r.items
            .map(
              (x) =>
                `<div class="spread item"><div>${customer(x.uid)}<small>${val(x.transaction_ref)} · ${dates(x)}</small></div><b>${money(x.net_amount ?? x.amount)}</b></div>`,
            )
            .join('') || 'No manual deposits.';
      } catch (err) {
        error($('funded'), err, history);
      }
    }
    $('fundRefresh').onclick = history;
    history();
    $('walletSearch').onsubmit = async (ev) => {
      ev.preventDefault();
      const box = $('matches');
      box.textContent = 'Searching…';
      try {
        const a = await api('users?q=' + enc(ev.target.elements.q.value.trim()));
        box.innerHTML =
          a.data
            .map(
              (x, j) =>
                `<div class="item spread"><div>${person(x)}<small>${val(x.email)} · ${val(x.phone)}</small></div><button data-fund="${j}">Fund wallet</button></div>`,
            )
            .join('') || 'No matching customers.';
        all('[data-fund]').forEach(
          (b) =>
            (b.onclick = () => {
              const u = a.data[b.dataset.fund];
              form(
                'Record deposit',
                `${person(u)}${f('amount', 'Deposit amount (₦) · minimum 2,000', 'number', '', 'min="2000" step="0.01" required')}${f('ref', 'Unique payment reference', 'text', '', 'required maxlength="100"')}${f('channel', 'Channel', ['transfer', 'cash', 'other'])}<div class="fields">${f('sender_name', 'Sender')}${f('date_sent', 'Date sent', 'date')}</div>${f('user_phone', 'Customer phone', 'tel', u.phone)}${f('note', 'Note', 'textarea')}`,
                'Review deposit',
                (v, _, d) => {
                  v.ref = v.ref.trim();
                  if (!v.ref) throw Error('Enter a payment reference.');
                  confirm(
                    'Confirm deposit',
                    `Credit ${money(v.amount)} to ${u.full_name} (${u.uid}) using ${v.ref}? Confirm receipt at the bank before crediting.`,
                    async () => {
                      const r = await api('manual-funding/credit', {
                        uid: u.uid,
                        ...v,
                        amount: +v.amount,
                      });
                      d.close();
                      box.innerHTML = '';
                      dialog('Deposit recorded', facts(r.data));
                      history();
                    },
                    'Credit wallet',
                  );
                  return false;
                },
              );
            }),
        );
      } catch (err) {
        error(box, err);
      }
    };
  }
  if (page === 'manual-funding') return wallet();
  if (['spin-chance', 'ck-transactions', 'josseyfey-refund'].includes(page)) return lookup();
  if (page === 'system-health') {
    heading(
      'System health',
      'Database connectivity and provider access.',
      `<button onclick="location.reload()">Refresh</button>`,
    );
    show(
      '<div class="two"><div class="panel stack" id="db"></div><div class="panel stack" id="provider"></div></div>',
    );
    api('system/health')
      .then(
        (a) =>
          ($('db').innerHTML =
            `<h2>Database ${badge(a.db.ok ? 'Online' : 'Offline')}</h2>${facts({ ...a.counts, 'Last check': date(a.time) })}`),
      )
      .catch((e) => error($('db'), e));
    api('tokens/vtu')
      .then((a) => {
        $('provider').innerHTML =
          `<h2>VTU access</h2>${facts({ Updated: date(a.data?.updated_at), Expires: date(a.data?.expires_at) })}<button id="renew">Refresh VTU token</button>`;
        $('renew').onclick = () =>
          confirm(
            'Refresh provider access?',
            'Request a new VTU token from the existing server integration.',
            async () => {
              await api('tokens/vtu/refresh', {});
              location.reload();
            },
          );
      })
      .catch((e) => error($('provider'), e));
    return;
  }
  if (isTx) {
    title = pending ? 'Pending orders' : 'Transactions';
    desc = 'Search the ledger and review a transaction before taking action.';
    path = pending ? 'transactions/pending' : 'transactions';
    cols = {
      Service: (x) => sub(cap(x.type), x.provider),
      Customer: person,
      Reference: 'request_id',
      Amount: (x) => money(x.amount_charged ?? x.amount),
      Status: status,
      'Date (WAT)': dates,
    };
    search = 'Request ID, phone, customer or email';
    openItem = (t) => txDrawer(t.id);
    fields = [
      ['type', 'Type'],
      ['provider', 'Provider'],
    ];
    sorts = ['created_at', 'amount', 'amount_charged', 'uid', 'provider'];
    if (!pending) {
      fields.push(
        ['status', 'Exact status'],
        ['uid', 'Customer UID'],
        ['request_id', 'Request ID'],
        ['service_id', 'Service ID'],
        ['phone', 'Phone'],
        ['email', 'Email'],
        ['date_from', 'From', 'date'],
        ['date_to', 'To', 'date'],
      );
      sorts.push('status', 'type', 'request_id', 'discount', 'phone');
    }
    extra = tabs([
      ['/admin/transactions', 'Wallet ledger'],
      ['/admin/transactions?tab=api', 'API transactions'],
      ['/admin/transactions/pending', 'Pending orders'],
      ['/admin/ck-transactions', 'CK lookup'],
      ['/admin/josseyfey-refund', 'Josseyfey refunds'],
    ]);
    buttons = '<button id="summaryBtn">Summary</button><button id="batchCheck">Verify pending</button>';
  }
  if (apiOrders) {
    title = 'API transactions';
    desc = 'Developer orders · One row per API request, including orders without a wallet entry.';
    mode = 'api-orders';
    path = 'transactions/developer';
    buttons = '<button id="reloadApi">Refresh</button>';
    search = 'Request, provider reference, phone or developer';
    openItem = apiDrawer;
    cols = {
      Service: (x) => sub(x.product_name || cap(x.category), x.provider || x.service_id),
      Developer: person,
      'Request ID': (x) =>
        sub(
          x.request_id,
          x.provider_request_id || x.provider_reference || x.provider_order_id || 'API #' + x.id,
        ),
      Amount: (x) =>
        x.category === 'airtime_cash'
          ? apiMoney(x.amount) + '<small>Payout</small>'
          : apiMoney(x.amount_charged) + '<small>Charged</small>',
      Status: apiStatus,
      'Date (WAT)': dates,
    };
    fields = [
      [
        'group',
        'Order group',
        [
          ['', 'All API orders'],
          ['pending', 'Pending / processing'],
          ['completed', 'Completed'],
          ['failed', 'Failed / cancelled'],
          ['refunded', 'Refunds including partial'],
        ],
      ],
      ['status', 'Exact status'],
      ['category', 'Category'],
      ['provider', 'Provider'],
      ['service_id', 'Service ID'],
      ['request_id', 'Request ID'],
      ['provider_request_id', 'Provider request ID'],
      ['uid', 'Developer UID'],
      ['email', 'Developer email'],
      ['date_from', 'From (WAT)', 'date'],
      ['date_to', 'To (WAT)', 'date'],
    ];
    sorts = [
      'created_at',
      'amount',
      'amount_charged',
      'uid',
      'provider',
      'status',
      'category',
      'request_id',
    ];
    extra += `<nav class="seg" aria-label="API order status">${[
      ['', 'All API orders'],
      ['pending', 'Pending'],
      ['completed', 'Completed'],
      ['failed', 'Failed'],
      ['refunded', 'Refunds'],
    ]
      .map(([v, label]) => `<button type="button" data-api-group="${v}">${label}</button>`)
      .join('')}</nav>`;
  }
  if (page === 'user') {
    path = 'users';
    desc = 'Review customer activity, access, identity and balances.';
    cols = {
      Customer: person,
      Email: 'email',
      Phone: 'phone',
      Balance: (x) => money(x.balance),
      Status: (x) => badge(x.is_locked ? 'Locked' : x.is_verified ? 'Verified' : 'Unverified'),
      Joined: (x) => date(x.created_at, true),
    };
    fields = [
      ['is_verified', 'Verified', yes],
      ['is_locked', 'Locked', yes],
      ['min_balance', 'Minimum balance', 'number'],
      ['max_balance', 'Maximum balance', 'number'],
      ['date_from', 'Joined after', 'date'],
      ['date_to', 'Joined before', 'date'],
    ];
    sorts.push('email', 'balance', 'full_name');
    openItem = (x) => customerDrawer(x.uid);
    buttons = pick('/admin/sessions', 'Sessions');
  }
  if (['api-keys', 'webhooks', 'terms', 'virtual-accounts'].includes(page)) {
    path = page;
    fields = [['uid', 'Customer UID']];
    if (page === 'terms') {
      cols = {
        UID: 'user_uid',
        Email: 'email',
        Accepted: (x) => badge(x.accepted ? 'Accepted' : 'No'),
        Date: (x) => date(x.accepted_at),
      };
      fields.push(['accepted', 'Accepted', yes]);
      sorts = ['accepted_at', 'accepted', 'user_uid'];
    } else if (page === 'virtual-accounts') {
      cols = {
        UID: 'uid',
        Name: 'account_name',
        Bank: 'bank_name',
        Number: 'account_number',
        Created: dates,
      };
      fields.push(['bank_name', 'Bank name']);
      sorts.push('bank_name');
    } else {
      title = page === 'api-keys' ? 'Developer API keys' : 'Webhooks';
      fields.push(['active', 'Enabled', yes]);
      sorts.push('active');
      extra = tabs([
        ['/admin/api-keys', 'API keys'],
        ['/admin/webhooks', 'Webhooks'],
      ]);
      cols =
        page === 'api-keys'
          ? {
              Name: 'name',
              Customer: person,
              Key: (x) => e((x.prefix || '') + '••••' + x.last4),
              Status: active,
              'Last used': (x) => date(x.last_used_at),
            }
          : {
              Endpoint: 'url',
              Customer: 'uid',
              Version: 'version',
              Status: active,
              'Last delivery': (x) => date(x.last_delivery_at),
            };
    }
  }
  if (page === 'referrals') {
    extra = tabs([
      ['/admin/referrals', 'Invitations'],
      ['/admin/referrals?tab=ledger', 'Rewards ledger'],
      ['/admin/campaign', 'Campaigns'],
    ]);
    if (tab === 'ledger') {
      path = 'referrals/transactions';
      fields = [
        ['uid', 'Customer UID'],
        ['type', 'Type'],
        ['date_from', 'From', 'date'],
        ['date_to', 'To', 'date'],
      ];
      cols = {
        UID: 'uid',
        Email: 'email',
        Type: 'type',
        Amount: (x) => money(x.amount),
        Reference: 'transaction_ref',
        Created: dates,
      };
    } else {
      path = 'referrals';
      fields = [
        ['referrer_uid', 'Referrer UID'],
        ['referred_uid', 'Invited UID'],
        ['claimed', 'Claimed', yes],
      ];
      sorts = ['created_at', 'referrer_uid', 'referred_uid', 'claimed'];
      cols = {
        Referrer: (x) => sub(x.referrer_uid, x.referrer_email),
        Invited: (x) => sub(x.referred_uid, x.referred_email),
        Reward: (x) => badge(x.claimed ? 'Claimed' : 'Unclaimed'),
        Created: dates,
      };
    }
  }
  if (page === 'sessions') {
    path = 'sessions-admin';
    desc = 'Review sign-ins and end selected sessions. Search applies to the displayed page.';
    search = 'Find a session on this page';
    sorts = ['expire'];
    cols = {
      Account: (x) => val(x.raw?.admin?.email || x.user?.email || 'Guest'),
      Type: (x) => (x.raw?.admin ? 'Administrator' : x.user ? 'Customer' : 'Guest'),
      UID: (x) => val(x.user?.uid),
      Expires: (x) => date(x.expire),
    };
  }
  if (page === 'airtime-cash') {
    sorts = [];
    extra = tabs([
      ['/admin/airtime-cash', 'Sales'],
      ['/admin/airtime-cash?tab=sms', 'Unmatched SMS'],
    ]);
    search = 'Phone or reference';
    path = '/api/airtime-cash/admin';
    if (tab === 'sms') {
      mode = 'sms';
      path += '/sms';
      cols = {
        Sender: 'sender',
        Network: 'network',
        Amount: (x) => money(x.parsed_amount),
        Message: 'body',
        Received: (x) => date(x.received_at),
      };
    } else {
      mode = 'cash';
      fields = [
        ['s', 'Status', [['', 'All'], 'awaiting_transfer', 'user_sent', 'completed', 'rejected']],
      ];
      cols = {
        Sale: 'id',
        Request: 'request_id',
        Customer: 'uid',
        Payout: (x) => money(x.payout_amount),
        Status: status,
        Created: dates,
      };
    }
  }
  listing();
  if (apiOrders) {
    $('reloadApi').onclick = load;
    document.querySelector('.seg a[href="/admin/transactions?tab=api"]').classList.add('on');
    return;
  }
  if (isTx) {
    $('summaryBtn').onclick = async () => {
      try {
        const a = await api('transactions/summary');
        dialog('Ledger totals', facts(a.totals) + facts(a.byStatus));
      } catch (e) {
        toast(e.message, true);
      }
    };
    $('batchCheck').onclick = () =>
      form(
        'Verify pending orders',
        `<p>This checks the oldest eligible VTU 1 and VTU 3 orders across the entire ledger, regardless of filters. Failed orders may be refunded automatically.</p>${f('limit', 'Maximum orders', 'number', 10, 'required min="1" max="50"')}`,
        'Verify orders',
        async (v) => {
          const r = await api('transactions/bulk-auto-verify', { limit: +v.limit });
          dialog(
            'Verification response',
            facts(r.results || { message: r.msg }) +
              (r.details || [])
                .map((x) => `<div class="item">${val(x.request_id)} · ${val(x.msg || x.action)}</div>`)
                .join(''),
          );
          load();
        },
      );
    if (/^\d+$/.test(params.get('id') || '')) txDrawer(params.get('id'));
  }
  if (page === 'user' && params.get('uid')) customerDrawer(params.get('uid'));
})();
