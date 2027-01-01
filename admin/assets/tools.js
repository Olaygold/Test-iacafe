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
    me,
    brand,
  } = Studio;
  const show = (h) => root.insertAdjacentHTML('beforeend', h),
    required = 'required',
    split = (s) => s.split(/[\s,;]+/).filter(Boolean),
    time = (s) => (s ? new Date(s).toISOString() : null),
    btn = (k, n) => `<button type="button" id="${k}">${n}</button>`,
    input = (key, name, type = 'text', v = '') => f(key, name, type, v, 'required'),
    row = (a, b, c) =>
      `<div class="item spread"><div><b>${e(a)}</b><small>${e(b)}</small></div><div class="flex">${c}</div></div>`,
    card = (title, html) => `<section class="panel stack"><h2>${title}</h2>${html}</section>`;
  if (page === 'login') {
    document.title = 'Sign in · IA Café';
    root.innerHTML = `<div class="login"><form class="panel stack" method="post" action="/admin/login">${brand}<div><h1>Admin sign in</h1><p>Use your administrator credentials to continue.</p></div><p class="warn" role="alert">${e(params.get('error'))}</p>${f('email', 'Email address', 'email', '', 'required autocomplete="username"')}<label>Password<input type="password" name="password" required autocomplete="current-password"><button type="button" id="reveal" class="bare" aria-label="Show password">${i('eye')}</button></label><button class="primary">Sign in ${i('arrow-right')}</button><a href="/" class="textlink">${i('arrow-left')} Back to IA Café</a></form></div>`;
    $('reveal').onclick = () => {
      const a = document.querySelector('input[name=password]'),
        x = a.type === 'password';
      a.type = x ? 'text' : 'password';
      $('reveal').innerHTML = i(x ? 'eye-off' : 'eye');
      $('reveal').setAttribute('aria-label', x ? 'Hide password' : 'Show password');
    };
    return;
  }
  async function run(box, fn) {
    box.innerHTML = '<div class="loading">Loading…</div>';
    try {
      await fn(box);
    } catch (err) {
      error(box, err, () => run(box, fn));
    }
  }
  function submit(id, handler) {
    $(id).onsubmit = async (ev) => {
      ev.preventDefault();
      const a = ev.currentTarget;
      try {
        await handler(Object.fromEntries(new FormData(a)), a);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
  function picker(mail) {
    return `<div class="stack"><div class="filters">${f('lookup', 'Find a recipient', 'search', '', 'placeholder="Name or email"')}${btn('pick', 'Find')}</div><div id="peopleList"></div>${f(mail ? 'emails' : 'uids', mail ? 'Recipient emails' : 'Customer UIDs', 'textarea', '', 'placeholder="Separate entries with commas"')}</div>`;
  }
  function bindPick(mail) {
    const area = document.querySelector('textarea[name=' + (mail ? 'emails' : 'uids') + ']');
    $('pick').onclick = async () => {
      let q = document.querySelector('[name=lookup]').value.trim();
      if (q.length < 2) return toast('Enter at least two characters.', true);
      run($('peopleList'), async (box) => {
        let a = await api((mail ? 'email/users' : 'notify/search-users') + '?q=' + enc(q)),
          list = (mail ? a.data : a.items) || [];
        box.innerHTML =
          list
            .map((x, j) =>
              row(
                x.full_name || x.email,
                x.uid || x.email,
                `<button type="button" data-pick="${j}">Add</button>`,
              ),
            )
            .join('') || 'No matches';
        all('[data-pick]', box).forEach(
          (b) =>
            (b.onclick = () => {
              const t = list[b.dataset.pick];
              area.value = [...new Set([...split(area.value), mail ? t.email : t.uid])].join(', ');
              b.textContent = 'Added';
              b.disabled = true;
            }),
        );
      });
    };
  }
  if (page === 'notifications') {
    heading(
      'Announcements',
      'Publish a site banner or send a notification to customer inboxes.',
      `<a href="/admin/push-notifications" class="action">${i('bell')}Push notifications</a><a class="action" href="/admin/emails">${i('mail')}Emails</a>`,
    );
    show(
      `<div class="two">${card(
        'Compose',
        `<form id="post" class="stack">${f('kind', 'Channel', [
          ['announcements', 'Announcement banner'],
          ['notifications', 'Inbox notification'],
        ])}<div id="inboxOnly" class="fields" hidden>${f('title', 'Title')}${f('type', 'Type', ['info', 'success', 'warning', 'error'])}</div>${input('message', 'Message', 'textarea')}${f(
          'audience',
          'Audience',
          [
            ['uids', 'Selected customers'],
            ['all', 'All customers'],
            ['low_balance', 'Low wallet balance'],
            ['no_pin', 'No PIN'],
            ['inactive_30d', 'Inactive for 30 days'],
          ],
        )}<div id="selectedUsers">${picker(false)}</div><div id="threshold" hidden>${f('threshold', 'Balance below (₦)', 'number', 100, 'min="0" step="0.01"')}</div>${f('priority', 'Priority', 'number', 0, 'min="0" step="1"')}<div class="fields"><div id="startField">${f('starts', 'Start (local time)', 'datetime-local')}</div>${f('end', 'Expiry (local time)', 'datetime-local')}</div><button class="primary">Review message</button></form>`,
      )}${card('Banner history', '<div id="history"></div>')}</div>`,
    );
    const h = $('post').elements;
    bindPick(false);
    h.audience.onchange = () => {
      $('selectedUsers').hidden = h.audience.value !== 'uids';
      $('threshold').hidden = h.audience.value !== 'low_balance';
    };
    h.kind.onchange = () => {
      $('inboxOnly').hidden = h.kind.value !== 'notifications';
      $('startField').hidden = !$('inboxOnly').hidden;
      h.namedItem('title').required = !$('inboxOnly').hidden;
    };
    const history = () =>
      run($('history'), async (b) => {
        const a = await api('notify/announcements');
        b.innerHTML =
          a.items
            .map((x, j) =>
              row(
                x.message,
                `${x.audience} · ${date(x.starts_at)} · ${x.active ? 'Enabled' : 'Inactive'}`,
                `${x.active ? `<button data-off="${j}">Deactivate</button>` : ''}<button class="danger" data-remove="${j}">Delete</button>`,
              ),
            )
            .join('') || 'No announcements.';
        for (const k of ['off', 'remove'])
          all(`[data-${k}]`, b).forEach(
            (v) =>
              (v.onclick = () => {
                const x = a.items[v.dataset[k]];
                confirm(
                  k === 'off' ? 'Deactivate announcement?' : 'Delete announcement?',
                  x.message,
                  async () => {
                    await api(
                      'notify/announcements/' + enc(x.id) + (k === 'off' ? '/deactivate' : ''),
                      k === 'off' ? {} : null,
                      k === 'off' ? 'POST' : 'DELETE',
                    );
                    history();
                  },
                );
              }),
          );
      });
    history();
    submit('post', (v, el) => {
      const inbox = v.kind === 'notifications',
        mode = ['all', 'uids'].includes(v.audience) ? v.audience : 'segment',
        uids = [...new Set(split(v.uids))],
        target = {
          mode,
          uids: mode === 'uids' ? uids : [],
          segment: mode === 'segment' ? v.audience : null,
          options: { balanceLT: +v.threshold },
        };
      if (mode === 'uids' && !uids.length) throw Error('Choose at least one customer.');
      if (v.end && new Date(v.end) <= new Date((!inbox && v.starts) || Date.now()))
        throw Error('Expiry must follow the start time.');
      const body = {
        priority: +v.priority,
        expiresAt: time(v.end),
        ...(inbox
          ? { title: v.title, body: v.message, type: v.type, target }
          : {
              message: v.message,
              startsAt: time(v.starts),
              audience: mode,
              uids: target.uids,
              segment: target.segment,
              options: target.options,
            }),
      };
      confirm(
        inbox ? 'Send to inboxes?' : 'Publish banner?',
        `${mode === 'uids' ? uids.join(', ') : h.audience.selectedOptions[0].text} · ${v.message}`,
        async () => {
          const r = await api('notify/' + v.kind, body);
          toast(inbox ? `${r.inserted} notifications added` : 'Banner saved');
          el.reset();
          h.kind.onchange();
          h.audience.onchange();
          $('peopleList').innerHTML = '';
          history();
        },
        inbox ? 'Send' : 'Publish',
      );
    });
    return;
  }
  if (page === 'maintenance') {
    heading(
      'Settings',
      'Manage access, availability and connected tools.',
      `<button id="addMaint" class="primary">${i('plus')}Set maintenance</button>`,
    );
    show(
      `<div class="two">${card('Page maintenance', '<div id="maintenance"></div>')}${card(
        'Access & configuration',
        [
          ['sessions', 'monitor-smartphone', 'Active sessions'],
          ['system-health', 'activity', 'System health'],
          ['terms', 'scroll-text', 'Terms acceptance'],
          ['api-keys', 'key-round', 'API keys'],
          ['webhooks', 'webhook', 'Webhooks'],
          ['price-rules', 'tags', 'Service pricing'],
        ]
          .map(
            ([k, icon, label]) =>
              `<a class="cardlink" href="/admin/${k}">${i(icon)}${label}${i('chevron-right')}</a>`,
          )
          .join('') +
          '<p class="hint">Admin access uses one server-configured login. Customer accounts are separate.</p>',
      )}</div>`,
    );
    const refresh = () =>
      run($('maintenance'), async (b) => {
        const a = await api('maintenance/list');
        let rows = a.maintenance;
        b.innerHTML =
          rows
            .map((x, j) =>
              row(
                x.page_path,
                x.message,
                `${badge(x.is_active ? 'Active' : 'Disabled')}<button data-edit="${j}">Edit</button>${x.is_active ? `<button data-clear="${j}">Clear</button>` : `<button data-delete="${j}">Delete</button>`}`,
              ),
            )
            .join('') || '<p>No maintenance entries.</p>';
        if (rows.some((x) => x.is_active)) {
          b.insertAdjacentHTML(
            'beforeend',
            '<button class="danger" id="clearAll">Clear all maintenance</button>',
          );
          $('clearAll').onclick = () =>
            confirm('Restore all pages?', 'This clears every active maintenance entry.', async () => {
              await api('maintenance/clear-all', {});
              refresh();
            });
        }
        all('[data-edit]', b).forEach((k) => (k.onclick = () => edit(rows[k.dataset.edit])));
        for (const op of ['clear', 'delete'])
          all(`[data-${op}]`, b).forEach(
            (k) =>
              (k.onclick = () => {
                const x = rows[k.dataset[op]];
                confirm(cap(op) + ' maintenance?', x.page_path, async () => {
                  await api('maintenance/' + op, { page_path: x.page_path });
                  refresh();
                });
              }),
          );
      });
    async function edit(x) {
      try {
        const options = x ? [x.page_path] : (await api('maintenance/pages')).pages;
        if (!options.length) throw Error('No site pages returned.');
        form(
          x ? 'Edit maintenance' : 'Set maintenance',
          f('page_path', 'Page', [...options.map((o) => [o, o]), ...(!x ? [['*', 'Entire site']] : [])]) +
            input('message', 'Customer message', 'textarea', x?.message) +
            f('info_message', 'Additional information', 'text', x?.info_message) +
            f(
              'duration_minutes',
              'Duration in minutes · 0 = indefinite',
              'number',
              x?.duration_minutes || 0,
              'min="0" required',
            ) +
            f('exempted_users', 'Exempt customer UIDs', 'text', (x?.exempted_users || []).join(', ')) +
            (x
              ? f(
                  'is_active',
                  'Enabled',
                  [
                    ['true', 'Yes'],
                    ['false', 'No'],
                  ],
                  x.is_active,
                )
              : ''),
          'Save maintenance',
          async (v) => {
            if (v.page_path === '*' && !(await Studio.ask('Change maintenance for the entire site?')))
              return false;
            await api('maintenance/' + (x ? 'update' : 'set'), {
              ...v,
              duration_minutes: +v.duration_minutes,
              exempted_users: split(v.exempted_users),
              ...(x ? { is_active: v.is_active === 'true' } : {}),
            });
            refresh();
          },
        );
      } catch (err) {
        toast(err.message, true);
      }
    }
    $('addMaint').onclick = () => edit();
    refresh();
    return;
  }
  if (page === 'emails') {
    heading(
      'Email campaigns',
      'Send now or save a scheduled campaign. Scheduled delivery requires a separate mail worker.',
    );
    show(
      `<div class="two">${card(
        'New email',
        `<form id="emailForm" class="stack">${f('recipientsType', 'Send to', [
          ['custom', 'Selected recipients'],
          ['all', 'All customers'],
        ])}<div id="custom">${picker(true)}</div>${f('cc', 'CC (comma separated)')}${input('subject', 'Subject')}${input('body', 'Message (HTML allowed)', 'textarea')}${f('color', 'Header colour', 'color', '#6448ed')}${f('attachments', 'Attachments', 'file', '', 'multiple')}${f('schedule', 'Save schedule (local time, optional)', 'datetime-local')}${f('recurring', 'Repeat scheduled email', [['', 'Never'], 'daily', 'weekly', 'monthly'])}<div class="flex">${btn('preview', 'Preview')}<button class="primary">Review email</button></div></form>`,
      )}${card('Saved campaigns', '<div id="campaigns"></div>')}</div>`,
    );
    bindPick(true);
    const a = $('emailForm').elements;
    a.recipientsType.onchange = () => ($('custom').hidden = a.recipientsType.value === 'all');
    $('preview').onclick = () => {
      const d = dialog(
        'Email preview',
        `<h2>${e(a.subject.value)}</h2><iframe title="Body preview" sandbox="" style="width:100%;height:340px;border:none"></iframe>`,
      );
      d.querySelector('iframe').srcdoc =
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'"><style>body{font:15px sans-serif;border-top:12px solid ${a.color.value};padding:20px}</style>${a.body.value}`;
    };
    const history = () =>
      run($('campaigns'), async (b) => {
        const list = await api('email/campaigns');
        b.innerHTML =
          list
            .map((x, j) => row(x.subject, date(x.scheduled_at), `<button data-del="${j}">Delete</button>`))
            .join('') || 'No scheduled emails.';
        all('[data-del]', b).forEach(
          (k) =>
            (k.onclick = () => {
              let x = list[k.dataset.del];
              confirm('Delete scheduled campaign?', x.subject, async () => {
                await api('email/campaigns/' + enc(x.id), null, 'DELETE');
                history();
              });
            }),
        );
      });
    history();
    submit('emailForm', (v, el) => {
      if (v.recipientsType === 'custom' && !v.emails.trim()) throw Error('Add recipient emails.');
      if (v.recurring && !v.schedule) throw Error('Choose a schedule first.');
      if (v.schedule && Date.parse(v.schedule) < Date.now()) throw Error('Choose a future time.');
      const fd = new FormData(el);
      fd.delete('lookup');
      if (v.schedule && v.cc.trim())
        throw Error('Scheduled mail does not support CC. Remove CC or send now.');
      if (v.schedule) fd.set('schedule', time(v.schedule));
      if (!a.attachments.files.length) fd.delete('attachments');
      confirm(
        v.schedule ? 'Save schedule?' : 'Send email?',
        `${v.subject} → ${v.recipientsType === 'all' ? 'Every customer' : v.emails}. ${v.schedule ? 'Saving only; requires a mail worker.' : 'Recipients within a batch may see each other’s addresses.'}`,
        async () => {
          const r = await api('email/send', fd);
          toast(v.schedule ? 'Schedule saved. Delivery requires a mail worker.' : r.msg);
          el.reset();
          a.recipientsType.onchange();
          $('peopleList').innerHTML = '';
          history();
        },
      );
    });
    return;
  }
  if (page === 'bot-manager') {
    heading(
      'WhatsApp bot',
      'Review device access and customer support activity.',
      btn('reloadBot', 'Refresh'),
    );
    show('<div id="bot" class="stack"></div>');
    const refresh = () =>
      run($('bot'), async (b) => {
        const base = '/api/bot/',
          s = await api(base + 'status'),
          cfg = await api(base + 'bot-enabled');
        b.innerHTML =
          `<div class="two">${card('Connection', `<div class="flex">${badge(s.connected ? 'Online' : 'Offline')}${badge(cfg.enabled ? 'Enabled' : 'Disabled')}</div>` + facts({ Phone: s.phoneNumber, 'Connected at': date(s.connectedAt), Reconnects: s.reconnectAttempts }) + `<div class="flex">${btn('power', cfg.enabled ? 'Disable bot' : 'Enable bot')}${s.connected ? '' : btn('qr', 'Get QR code')}</div>`)}${card('Support activity', '<div id="botStats"></div>' + btn('chats', 'View human chats'))}</div>` +
          card(
            'Customer messages',
            '<p>Use push notifications or email for bulk delivery. The WhatsApp endpoint only counts linked accounts.</p><a class=\"textlink\" href=\"/admin/push-notifications\">Open push notifications →</a>',
          );
        $('power').onclick = () =>
          confirm(
            'Change bot access?',
            cfg.enabled ? 'Disable WhatsApp service?' : 'Enable WhatsApp service?',
            async () => {
              await api(base + 'toggle', { enabled: !cfg.enabled });
              refresh();
            },
          );
        if ($('qr'))
          $('qr').onclick = async () => {
            try {
              let r = await api(base + 'qr');
              if (!/^data:image\/png;base64,/.test(r.qr)) throw Error('QR unavailable');
              let d = dialog(
                'Private device pairing',
                `<img alt="Pairing QR" style="max-width:100%" src="${e(r.qr)}"><p>Do not share. Valid for ${num(r.expiresIn)} seconds.</p>`,
              );
              setTimeout(() => d.close(), 1000 * r.expiresIn);
            } catch (err) {
              toast(err.message, true);
            }
          };
        run($('botStats'), async (node) => {
          const r = await api(base + 'admin/stats-summary');
          node.innerHTML = facts({ 'Linked customers': r.linkedUsers, 'Open tickets': r.openTickets });
        });
        $('chats').onclick = async () => {
          const d = dialog('Human chats', '<div id="chatRows"></div>');
          run(d.querySelector('#chatRows'), async (x) => {
            let r = await api(base + 'human-chats');
            x.innerHTML =
              r.chats.map((c) => row(c.name || c.uid, c.phone, `${num(c.mins)} min`)).join('') ||
              'No chats returned.';
          });
        };
      });
    $('reloadBot').onclick = refresh;
    refresh();
    return;
  }
  if (page === 'campaign') {
    heading('Referral campaigns', 'Access requires the existing administrator-enabled customer session.');
    show('<section id="refcamp" class="panel stack"></section>');
    const base = '/api/referral/admin/campaign/',
      refresh = () =>
        run($('refcamp'), async (b) => {
          let r;
          try {
            r = await api(base + 'all');
          } catch (err) {
            b.innerHTML = `<p>${e(err.message)}</p><p>The campaign API checks a customer admin flag separately from the dashboard login. No changes were made.</p><a class="textlink" href="/admin/referrals">Return to referrals</a>`;
            return;
          }
          b.innerHTML =
            `<div>${btn('launch', 'Create campaign')}</div>` +
            (r.campaigns
              .map((x, j) =>
                row(
                  x.title,
                  `${date(x.start_date)} – ${date(x.end_date)}`,
                  `${badge(x.status)}<button data-rank="${j}">Leaderboard</button>${x.status === 'active' ? `<button data-end="${j}">End</button>` : ''}`,
                ),
              )
              .join('') || 'No campaigns');
          $('launch').onclick = () =>
            form(
              'Create campaign',
              input('title', 'Title') +
                f('description', 'Description', 'textarea') +
                input('start_date', 'Start', 'datetime-local') +
                input('end_date', 'End', 'datetime-local'),
              'Create',
              async (v) => {
                if (v.start_date >= v.end_date) throw Error('End must follow start.');
                await api(base + 'create', {
                  ...v,
                  start_date: time(v.start_date),
                  end_date: time(v.end_date),
                });
                refresh();
              },
            );
          all('[data-end]').forEach(
            (k) =>
              (k.onclick = () => {
                let x = r.campaigns[k.dataset.end];
                confirm('End campaign?', x.title, async () => {
                  await api(base + 'end/' + enc(x.id), {}, 'PUT');
                  refresh();
                });
              }),
          );
          all('[data-rank]').forEach(
            (k) =>
              (k.onclick = () => {
                const d = dialog('Leaderboard', '<div></div>');
                run(d.querySelector('.popbody'), async (n) => {
                  const l = await api(base + 'leaderboard/' + enc(r.campaigns[k.dataset.rank].id));
                  n.innerHTML = l.leaderboard.map((x) => facts(x)).join('') || 'No participants.';
                });
              }),
          );
        });
    refresh();
    return;
  }
  if (page === 'smm-pannel') {
    location.replace('/admin/smm-pricing');
    return;
  }
  if (page === 'smm-pricing') {
    heading(
      'Social pricing',
      'Review the service catalogue and control availability.',
      btn('logs', 'Sync history') + btn('syncNow', 'Sync services'),
    );
    show(
      `<section class="panel stack"><form id="social" class="filters">${f('q', 'Search', 'search')}${f('category', 'Category', [['', 'All categories']])}${f(
        'active',
        'Availability',
        [
          ['', 'All'],
          ['true', 'Active'],
          ['false', 'Disabled'],
        ],
      )}<button class="primary">Search</button></form><div id="fx"></div><div id="sociallist"></div></section>`,
    );
    let n = 1;
    const refresh = () =>
      run($('sociallist'), async (b) => {
        let a = await api(
          'smm/services?' +
            new URLSearchParams({ ...Object.fromEntries(new FormData($('social'))), page: n, pageSize: 25 }),
        );
        b.innerHTML =
          (a.data
            .map((x, j) =>
              row(
                x.name,
                `${x.category} · ${x.min}–${x.max} · ₦ per 1K: ${num(x.price_ngn_per_1k)} retail / ${num(x.price_ngn_per_1k_api)} API · USD ${num(x.provider_rate_usd_per_1k)} cost`,
                `${badge(x.active ? 'Active' : 'Disabled')}<button data-social="${j}">${x.active ? 'Disable' : 'Enable'}</button>`,
              ),
            )
            .join('') || 'No services') +
          `<div class="pager">Page ${n} · ${num(a.total)} services<div class="flex"><button id="prev" ${n === 1 ? 'disabled' : ''}>Back</button><button id="next" ${n * 25 >= a.total ? 'disabled' : ''}>Next</button></div></div>`;
        $('prev').onclick = () => {
          n--;
          refresh();
        };
        $('next').onclick = () => {
          n++;
          refresh();
        };
        all('[data-social]').forEach(
          (k) =>
            (k.onclick = () => {
              let x = a.data[k.dataset.social];
              confirm('Change availability?', `${x.active ? 'Disable' : 'Enable'} ${x.name}`, async () => {
                await api('smm/services/' + enc(x.id), { active: !x.active }, 'PATCH');
                refresh();
              });
            }),
        );
      });
    $('syncNow').onclick = () =>
      confirm(
        'Sync services?',
        'This applies the provider feed and current pricing rules to the catalogue.',
        async () => {
          await api('smm/sync', {});
          location.reload();
        },
      );
    $('logs').onclick = () =>
      run(dialog('Recent syncs', '').querySelector('.popbody'), async (el) => {
        let r = await api('smm/sync-log');
        el.innerHTML = r.data.map((x) => facts(x)).join('') || 'No sync history.';
      });
    api('smm/categories')
      .then((x) => x.data.forEach((c) => $('social').elements.category.add(new Option(c, c))))
      .catch((err) => toast(err.message, true));
    api('smm/fx-rate')
      .then((r) => ($('fx').textContent = `USD 1 = ${money(r.usd_to_ngn)}`))
      .catch(() => ($('fx').textContent = 'Exchange rate unavailable.'));
    submit('social', () => {
      n = 1;
      refresh();
    });
    refresh();
  }
})();
