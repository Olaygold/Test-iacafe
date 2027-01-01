'use strict';
(() => {
  const {
    $,
    all,
    root,
    page,
    api,
    heading,
    form,
    field: f,
    esc: e,
    dialog,
    facts,
    confirmAction: confirm,
    toast,
    i,
    date,
    badge,
    error,
    money,
    ask,
  } = Studio;
  const card = (name, h) => `<section class="panel stack"><h2>${e(name)}</h2>${h}</section>`;
  const item = (name, detail, right) =>
    `<div class="item spread"><div class="teamText"><b>${e(name)}</b><small>${e(detail)}</small></div><div class="flex">${right}</div></div>`;
  const pass =
    f(
      'password',
      'Temporary password · 12+ characters',
      'password',
      '',
      'autocomplete="new-password" minlength="12" required',
    ) + '<small>Share privately. The staff member must change this before accessing any records.</small>';
  let model, who;
  async function task(box, fn) {
    box.textContent = 'Loading…';
    try {
      await fn();
    } catch (err) {
      error(box, err, () => task(box, fn));
    }
  }
  if (page === 'staff') {
    heading(
      'Staff & access',
      'Manage staff accounts and review activity. Your owner login is separate.',
      `<button id="auditAll">${i('activity')}Activity log</button><button class="primary" disabled id="invite">${i('plus')}Add staff</button>`,
    );
    root.insertAdjacentHTML('beforeend', '<div id="roster" class="stack"></div>');
    const reload = () =>
      task($('roster'), async () => {
        model = await api('team');
        $('invite').disabled = false;
        const rows = model.accounts;
        const metrics = [
          ['Staff accounts', rows.length],
          ['Active', rows.filter((x) => x.active).length],
          ['Disabled', rows.filter((x) => !x.active).length],
          ['Password change due', rows.filter((x) => x.active && x.must_change).length],
        ];
        $('roster').innerHTML =
          `<div class="stats">${metrics.map(([k, v]) => `<div class="panel"><small>${k}</small><h1>${v}</h1></div>`).join('')}</div>` +
          card(
            'Team directory',
            `<div class="filters">${f('query', 'Search', 'search', '', 'placeholder="Name or email"')}${f('filter', 'Role', [['', 'All roles'], ...Object.keys(model.presets)])}${f(
              'state',
              'Access',
              [
                ['', 'All accounts'],
                ['on', 'Active'],
                ['off', 'Disabled'],
              ],
            )}<button id="rosterRefresh">Refresh</button></div><div id="people"></div>`,
          ) +
          `<p class="hint">Viewer reads orders. Support can also inspect customers and referrals. Finance includes manual wallet credits. Custom lets you choose individual permissions. Only the owner can manage staff, adjust balances, issue refunds or change platform settings.</p>`;
        function draw() {
          let q = document.querySelector('[name=query]').value.trim().toLowerCase(),
            role = document.querySelector('[name=filter]').value,
            status = document.querySelector('[name=state]').value;
          $('people').innerHTML =
            rows
              .filter(
                (x) =>
                  (!role || x.role === role) &&
                  (!status || x.active === (status === 'on')) &&
                  (x.name + ' ' + x.email).toLowerCase().includes(q),
              )
              .map((x) =>
                item(
                  x.name,
                  x.email +
                    ' · ' +
                    x.role +
                    ' · ' +
                    (x.last_login ? 'Last login ' + date(x.last_login) : 'Not signed in yet'),
                  `${badge(!x.active ? 'Disabled' : x.must_change ? 'Pending' : 'Active')}<button data-member="${e(x.id)}">Manage ${i('chevron-right', 14)}</button>`,
                ),
              )
              .join('') || '<p class="hint">No matching staff. Use Add staff to create an account.</p>';
          all('[data-member]').forEach(
            (b) => (b.onclick = () => manage(rows.find((x) => String(x.id) === b.dataset.member))),
          );
        }
        $('rosterRefresh').onclick = reload;
        all('input,select', $('roster')).forEach((a) => (a.oninput = draw));
        draw();
      });
    function edit(x, parent) {
      const role = x?.role || 'Viewer';
      const d = form(
        x ? 'Edit staff access' : 'Create staff account',
        f('name', 'Full name', 'text', x?.name, 'required minlength="2" maxlength="100"') +
          f('email', 'Staff email', 'email', x?.email, 'required autocomplete="off"') +
          f('role', 'Role', Object.keys(model.presets), role) +
          `<div id="grantRows" class="stack"></div><p id="fundWarn" class="warn" hidden>Manual funding permits real wallet credits. Grant only to authorised finance staff.</p>` +
          (x ? '<small>Saving revokes all active sessions for this account.</small>' : pass),
        x ? 'Save & revoke sessions' : 'Create account',
        async (v) => {
          const permissions = all('#grantRows input:checked', d).map((n) => n.value);
          if (
            permissions.includes('fund') &&
            !(await ask('Allow this account to credit customer wallets using verified payments?'))
          )
            return false;
          await api(x ? 'team/' + x.id : 'team', {
            ...v,
            permissions,
            ...(x ? { action: 'edit', version: x.version } : {}),
          });
          parent?.close();
          toast(x ? 'Access updated' : 'Account created');
          reload();
        },
      );
      const show = () => {
        const val = d.querySelector('[name=role]').value,
          custom = val === 'Custom',
          list = custom ? x?.permissions || [] : model.presets[val];
        $('grantRows').innerHTML = Object.entries(model.permissions)
          .map(
            ([k, label]) =>
              `<label class="teamCheck"><input type="checkbox" value="${k}" ${list.includes(k) ? 'checked' : ''} ${custom ? '' : 'disabled'}>${e(label)}</label>`,
          )
          .join('');
        const warn = () => ($('fundWarn').hidden = !d.querySelector('[value=fund]').checked);
        $('grantRows').onchange = warn;
        warn();
      };
      d.querySelector('[name=role]').onchange = show;
      show();
    }
    function manage(x) {
      const d = dialog(
        'Manage staff',
        `<div class="stack"><div class="spread"><h2>${e(x.name)}</h2>${badge(x.active ? 'Active' : 'Disabled')}</div>${facts({ Email: x.email, Role: x.role, 'Last login (WAT)': date(x.last_login), Created: date(x.created_at), 'Password change required': x.must_change ? 'Yes' : 'No' })}<h2>Permissions</h2>${x.permissions.map((k) => `<div>${i('circle-check', 14)} ${e(model.permissions[k])}</div>`).join('')}<div class="flex"><button id="editStaff" class="primary">Edit details & role</button><button id="activityOne">Activity</button><button id="resetStaff">Reset password</button><button id="revokeStaff">Revoke sessions</button><button class="${x.active ? 'danger' : ''}" id="toggleStaff">${x.active ? 'Deactivate' : 'Activate'}</button></div></div>`,
      );
      const update = async (action, v = {}) => {
        await api('team/' + x.id, { action, version: x.version, ...v });
        d.close();
        toast('Account updated');
        reload();
      };
      $('editStaff').onclick = () => edit(x, d);
      $('activityOne').onclick = () => activity(x);
      $('resetStaff').onclick = () =>
        form('Reset staff password', pass, 'Reset & revoke sessions', (v) => update('reset', v));
      $('revokeStaff').onclick = () =>
        confirm('Revoke all sessions?', `${x.email} must sign in again.`, () => update('revoke'));
      $('toggleStaff').onclick = () =>
        confirm(
          x.active ? 'Deactivate staff?' : 'Activate staff?',
          `${x.email} · ${x.active ? 'All current sessions lose access.' : 'The account can sign in again.'}`,
          () => update(x.active ? 'disable' : 'enable'),
        );
    }
    function activity(x) {
      const d = dialog(
        x ? 'Activity · ' + x.name : 'Staff activity',
        '<div class="stack"><small>Time in WAT · HTTP codes describe request responses, not settlement.</small><div id="events"></div></div>',
        'wide',
      );
      let before = '',
        past = [];
      const load = () =>
        task($('events'), async () => {
          const r = await api(`team/activity?id=${x?.id || ''}&before=${before}`);
          $('events').innerHTML =
            (r.rows
              .map((t) =>
                item(
                  t.action + (t.target ? ' · ' + t.target : ''),
                  `${date(t.occurred_at)} · ${t.actor} · Staff #${t.staff_id}`,
                  badge(t.outcome),
                ),
              )
              .join('') || 'No activity yet.') +
            `<div class="flex"><button id="newer" ${past.length ? '' : 'disabled'}>Newer</button><button id="older" ${r.more ? '' : 'disabled'}>Older</button></div>`;
          $('newer').onclick = () => {
            before = past.pop();
            load();
          };
          $('older').onclick = () => {
            past.push(before);
            before = r.rows.at(-1).id;
            load();
          };
        });
      load();
    }
    $('invite').onclick = () => edit();
    $('auditAll').onclick = () => activity();
    reload();
    return;
  }
  // Staff have their own workspace. Every data request is authorised again server-side.
  root.innerHTML = `<div class="spread"><a class="brand" href="/admin/work"><img alt="" width="35" src="/admin/assets/brand.svg"> IA Café</a><a class="action" href="/admin/logout">Sign out ${i('log-out')}</a></div><div id="work" class="stack"></div>`;
  function password() {
    form(
      'Change your password',
      f('current', 'Current password', 'password', '', 'required autocomplete="current-password"') +
        f(
          'password',
          'New password · 12+ characters',
          'password',
          '',
          'required minlength="12" autocomplete="new-password"',
        ) +
        f('again', 'Confirm new password', 'password', '', 'required autocomplete="new-password"') +
        '<p>All sessions will end. Sign in again with your new password.</p>',
      'Change password',
      async (v) => {
        if (v.again !== v.password) throw Error('Passwords do not match.');
        await api('team/password', { current: v.current, password: v.password });
        location.replace('/admin');
      },
    );
  }
  task($('work'), async () => {
    model = await api('team/me');
    who = model.member;
    if (!who) throw Error('Sign in with a staff account.');
    document.title = 'Staff workspace · IA Café';
    const has = (k) => who.permissions.includes(k);
    $('work').innerHTML =
      `<div class="spread"><div><h1>${e(who.name)}</h1><p>${e(who.role)} · ${e(who.email)}</p></div><button id="changePass">Change password</button></div>`;
    $('changePass').onclick = password;
    if (who.must_change) {
      $('work').insertAdjacentHTML(
        'beforeend',
        card(
          'Finish setting up your account',
          '<p>Replace your temporary password before opening customer records.</p>',
        ),
      );
      password();
      return;
    }
    const tabs = [
      ['customers', 'Customers', 'users'],
      ['orders', 'Orders', 'transactions'],
      ['orders', 'Pending orders', 'transactions/pending'],
      ['referrals', 'Referrals', 'referrals'],
      ['fund', 'Recent funding', 'manual-funding/recent'],
    ].filter(([k]) => has(k));
    $('work').insertAdjacentHTML(
      'beforeend',
      `<section class="panel stack"><div class="flex" id="workTabs">${tabs.map(([, title], j) => `<button data-tab="${j}">${title}</button>`).join('')}</div>${has('fund') ? '<p class="hint">To record a verified payment, find the customer in Customers and select Fund wallet.</p>' : ''}<form class="filters" id="workSearch">${f('q', 'Search', 'search', '', 'placeholder="Search records"')}<button class="primary">Search</button></form><div id="workList"></div></section>`,
    );
    let tab = 0,
      n = 1,
      q = '',
      serial = 0;
    async function load() {
      const seq = ++serial,
        [key, , path] = tabs[tab],
        box = $('workList');
      $('workSearch').hidden = key === 'fund';
      all('[data-tab]').forEach((b) => b.classList.toggle('primary', +b.dataset.tab === tab));
      box.textContent = 'Loading…';
      try {
        const r = await api(`${path}?page=${n}&pageSize=20&q=${encodeURIComponent(q)}&limit=25`);
        if (seq !== serial) return;
        const rows = r.items || r.data;
        box.innerHTML =
          (rows
            .map((x, j) =>
              key === 'customers'
                ? item(
                    x.full_name || x.uid,
                    `${x.email} · ${x.phone || '—'} · ${x.uid}`,
                    `<b>${money(x.balance)}</b><button data-profile="${j}">View</button>${has('fund') ? `<button data-fund="${j}">Fund wallet</button>` : ''}`,
                  )
                : key === 'orders'
                  ? item(
                      x.product || x.type,
                      `${x.uid} · ${x.request_id} · ${date(x.created_at)}`,
                      `${badge(x.status)}<b>${money(x.amount_charged ?? x.amount)}</b><button data-order="${j}">View</button>`,
                    )
                  : key === 'referrals'
                    ? item(
                        x.referrer_email || x.referrer_uid,
                        'Invited ' + (x.referred_email || x.referred_uid),
                        badge(x.claimed ? 'Claimed' : 'Unclaimed'),
                      )
                    : item(
                        x.uid,
                        `${date(x.created_at)} · ${x.transaction_ref}`,
                        `<b>${money(x.net_amount ?? x.amount)}</b>`,
                      ),
            )
            .join('') || '<p>No matching records.</p>') +
          (key === 'fund'
            ? ''
            : `<div class="pager">Page ${n}<div class="flex"><button id="prev" ${n <= 1 ? 'disabled' : ''}>Back</button><button id="next" ${20 * n >= r.total ? 'disabled' : ''}>Next</button></div></div>`);
        if ($('prev')) {
          $('prev').onclick = () => {
            n--;
            load();
          };
          $('next').onclick = () => {
            n++;
            load();
          };
        }
        all('[data-order]').forEach(
          (b) => (b.onclick = () => dialog('Order details', facts(rows[b.dataset.order]))),
        );
        all('[data-profile]').forEach(
          (b) =>
            (b.onclick = () => {
              const x = rows[b.dataset.profile],
                d = dialog('Customer profile', '<div class="stack"></div>'),
                node = d.querySelector('.stack');
              task(node, async () => {
                const a = await api('users/' + encodeURIComponent(x.uid)),
                  u = a.user;
                node.innerHTML =
                  facts({
                    Name: u.full_name,
                    UID: u.uid,
                    Email: u.email,
                    Phone: u.phone,
                    Balance: money(u.balance),
                  }) +
                  (has('edit') ? '<button id="editContact">Edit contact details</button>' : '') +
                  '<h2>Recent activity</h2>' +
                  a.recentTransactions
                    .map((t) => item(t.product || t.type, date(t.created_at), badge(t.status)))
                    .join('');
                if (has('edit'))
                  node.querySelector('#editContact').onclick = () =>
                    form(
                      'Edit contact details',
                      f('full_name', 'Name', 'text', u.full_name, 'required minlength="2" maxlength="100"') +
                        f('phone', 'Phone', 'tel', u.phone, 'required'),
                      'Save changes',
                      async (v) => {
                        await api('users/' + encodeURIComponent(u.uid), v, 'PATCH');
                        d.close();
                        load();
                      },
                    );
              });
            }),
        );
        all('[data-fund]').forEach(
          (b) =>
            (b.onclick = () => {
              const u = rows[b.dataset.fund];
              form(
                'Fund wallet',
                `<p>${e(u.full_name)} · ${e(u.uid)} · ${e(u.email)}</p>` +
                  f('amount', 'Amount (₦)', 'number', '', 'min="2000" step="0.01" required') +
                  f('ref', 'Unique bank payment reference', 'text', '', 'required maxlength="100"') +
                  f('note', 'Note'),
                'Review deposit',
                async (v) => {
                  if (!v.ref.trim()) throw Error('Enter a payment reference.');
                  if (
                    !(await ask(
                      `Confirm receipt at the bank. Credit ${money(v.amount)} to ${u.uid} using ${v.ref}? This moves real funds.`,
                    ))
                  )
                    return false;
                  const result = await api('manual-funding/credit', {
                    ...v,
                    amount: +v.amount,
                    uid: u.uid,
                    channel: 'transfer',
                  });
                  dialog('Deposit recorded', facts(result.data));
                  load();
                },
              );
            }),
        );
      } catch (err) {
        if (seq === serial) error(box, err, load);
      }
    }
    all('[data-tab]').forEach(
      (b) =>
        (b.onclick = () => {
          tab = +b.dataset.tab;
          n = 1;
          q = '';
          $('workSearch').reset();
          load();
        }),
    );
    $('workSearch').onsubmit = (ev) => {
      ev.preventDefault();
      q = $('workSearch').elements.q.value.trim();
      n = 1;
      load();
    };
    load();
  });
})();
