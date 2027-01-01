(() => {
  const {
    $,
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
    badge,
    dialog,
    error,
    heading,
    exportRows,
  } = Studio;
  const today = new Date().toLocaleDateString('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    weekday: 'long',
  });
  const tile = (label, value, note, icon, tone, href) =>
    `<a class="stat" href="/admin/${href}"><div class="flex"><span class="square ${tone}">${i(icon, 19)}</span>${label}${i('arrow-up-right', 16)}</div><strong>${value}</strong><small>${note}</small></a>`;
  const dot = (color, label) => `<span class="legend"><b style="background:${color}"></b>${e(label)}</span>`;
  function statusRing(map) {
    let groups = { Successful: 0, Pending: 0, Failed: 0, Refunded: 0, Other: 0 };
    for (const [k, n] of Object.entries(map || {})) {
      const s = k.toLowerCase().replace(/-api$/, '');
      groups[
        /^(success|successful|completed|approved|delivered|paid)$/.test(s)
          ? 'Successful'
          : /pend|processing|held|hold|queue|initiat/.test(s)
            ? 'Pending'
            : /fail|cancel|reject|declin/.test(s)
              ? 'Failed'
              : /refund|revers/.test(s)
                ? 'Refunded'
                : 'Other'
      ] += +n;
    }
    const total = Object.values(groups).reduce((a, b) => a + b, 0),
      colors = ['#6749f5', '#ffb447', '#f27078', '#26b49d', '#a5b0c7'];
    let last = 0,
      rows = '',
      arcs = '';
    Object.entries(groups).forEach(([label, n], k) => {
      if (!n && k > 2) return;
      let pct = total ? (n / total) * 100 : 0,
        gap = pct === 100 ? 0 : Math.min(0.75, pct / 3);
      arcs += `<circle cx="100" cy="100" r="85" fill="none" stroke="${colors[k]}" stroke-width="22" pathLength="100" transform="rotate(-90 100 100)" stroke-dasharray="${pct - gap} ${100 - pct + gap}" stroke-dashoffset="${-last}"><title>${label}: ${num(n)}</title></circle>`;
      last += pct;
      rows += `<div class="ringrow">${dot(colors[k], label)}<b>${num(n)}</b><small>${+pct.toFixed(1)}%</small></div>`;
    });
    return `<div class="spread"><h2>Transaction status</h2><small>All time</small></div><div class="ring"><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="85" fill="none" stroke="#f2f3fa" stroke-width="22"/>${arcs}</svg><div><strong>${num(total)}</strong><small>Transactions</small></div></div>${rows}`;
  }
  const quick = () =>
    dialog(
      'Quick actions',
      `<div class="choices">${[
        ['manual-funding', 'wallet', 'Fund a wallet'],
        ['user', 'users', 'Manage a customer'],
        ['transactions/pending', 'clock-3', 'Review pending orders'],
        ['plan-centre', 'database', 'Manage data plans'],
        ['notifications', 'megaphone', 'Post an announcement'],
        ['giveaways', 'gift', 'Manage giveaways'],
      ]
        .map(([k, v, t]) => `<a href="/admin/${k}">${i(v)}${t}${i('chevron-right')}</a>`)
        .join('')}</div>`,
    );
  const head =
    page === 'dashboard' ? 'Dashboard overview' : page === 'analysis' ? 'Analytics' : 'Provider balances';
  heading(
    head,
    page === 'dashboard'
      ? 'A snapshot of your platform’s activity.'
      : page === 'analysis'
        ? 'Deposits, service activity and customer balances.'
        : 'Check provider accounts and funding alerts.',
    `<button id="reloadHome">${i('refresh-cw', 16)}Refresh</button>${page === 'dashboard' ? `<button class="primary" id="quick">${i('plus', 18)}Quick actions</button>` : ''}`,
  );
  if ($('quick')) $('quick').onclick = quick;
  root.insertAdjacentHTML(
    'beforeend',
    '<div id="metrics" class="stats"></div><div id="insights" class="insights"><section class="panel" id="trend"></section><section class="panel" id="ring"></section></div><section id="recent" class="panel flush"></section><div id="extraStats"></div>',
  );
  const list = (title, cols, rows) =>
    `<section class="panel flush"><h2 class="pad">${title}</h2><div class="scroll"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>${!rows.length ? '<div class="empty">No records yet.</div>' : ''}</div></section>`;
  let sample = [],
    total = 0;
  function chart() {
    const count = +$('range').value,
      now = Date.now(),
      bins = 12,
      step = (count * 3600000) / bins,
      start = now - count * 3600000,
      points = Array.from({ length: bins }, (_, j) => ({ time: start + j * step, sales: 0, funding: 0 }));
    let included = 0;
    for (const x of sample) {
      let j = Math.floor((+new Date(x.created_at) - start) / step);
      if (j < 0 || j >= bins || !Number.isFinite(j)) continue;
      included++;
      if (
        !/^(success|successful|completed|delivered|approved|paid)(-api)?$/i.test(x.status) ||
        /refund|credit|return|adjust|reversal/i.test(x.type)
      )
        continue;
      if (/^deposit$/i.test(x.type)) points[j].funding += Number(x.amount) || 0;
      else points[j].sales += Number(x.amount_charged) || 0;
    }
    const capped = total > sample.length && Date.parse(sample.at(-1)?.created_at) > start;
    let data = capped ? points.filter((p) => p.time >= Date.parse(sample.at(-1)?.created_at)) : points;
    if (data.length < 3) {
      $('source').textContent = 'Latest 200 entries · WAT';
      $('plot').innerHTML =
        '<div class="empty">Not enough complete periods in the latest 200 records. Choose a shorter window.</div>';
      return;
    }
    const width = $('plot').clientWidth || 600,
      h = 225,
      left = 54,
      right = 18,
      w = width - left - right,
      bottom = h - 32,
      top = 12;
    const peak = Math.max(4, ...data.flatMap((p) => [p.sales, p.funding])),
      unit = 10 ** Math.floor(Math.log10(peak / 4)),
      max = Math.ceil(peak / 4 / unit) * unit * 4;
    const x = (j) => left + (w * j) / (data.length - 1),
      y = (n) => bottom - ((bottom - top) * n) / max,
      fmt = (n) => '₦' + Intl.NumberFormat('en', { notation: 'compact' }).format(n).toLowerCase(),
      time = (t) =>
        new Date(t).toLocaleString('en-GB', {
          timeZone: 'Africa/Lagos',
          ...(count > 48 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' }),
        });
    let svg = `<svg width="100%" height="${h}" role="img" aria-label="Completed transaction amounts by time, WAT">`;
    for (let j = 0; j < 5; j++) {
      const n = (max * j) / 4;
      svg += `<text x="0" y="${y(n) + 4}">${fmt(n)}</text><path d="M${left} ${y(n)}h${w}" stroke="var(--line)" stroke-dasharray="4 4"/>`;
    }
    for (let j = 0; j < data.length; j++) {
      if (j % Math.ceil(data.length / (width < 450 ? 4 : 7)) === 0)
        svg += `<text x="${x(j)}" y="${h - 5}" text-anchor="middle">${time(data[j].time)}</text>`;
    }
    for (const [key, color] of [
      ['funding', '#20b99d'],
      ['sales', '#6645f5'],
    ]) {
      const vals = data.map((p) => y(p[key]));
      let line = `M${x(0)} ${vals[0]}`;
      for (let j = 1; j < vals.length; j++) {
        const m = (x(j - 1) + x(j)) / 2;
        line += ` C${m},${vals[j - 1]} ${m},${vals[j]} ${x(j)},${vals[j]}`;
      }
      svg += `<defs><linearGradient id="g${key}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".17"/><stop offset="1" stop-color="${color}" stop-opacity=".005"/></linearGradient></defs><path d="${line} L${x(vals.length - 1)} ${bottom} H${left}Z" fill="url(#g${key})"/><path d="${line}" stroke="${color}" stroke-width="2.7" fill="none" stroke-linecap="round"/>`;
    }
    $('plot').innerHTML = svg + '</svg><div class="plot-tip" hidden></div>';
    $('source').textContent = capped
      ? `Complete intervals within latest ${sample.length} entries · WAT`
      : `${num(included)} ledger entries · Completed amounts · WAT`;
    const tip = $('plot').lastElementChild;
    $('plot').onpointermove = (ev) => {
      const j = Math.min(
          data.length - 1,
          Math.max(
            0,
            Math.round(
              ((ev.clientX - $('plot').getBoundingClientRect().left - left) / w) * (data.length - 1),
            ),
          ),
        ),
        p = data[j];
      tip.hidden = false;
      tip.style.left = Math.max(0, Math.min(width - 185, x(j) - 85)) + 'px';
      tip.innerHTML = `${time(p.time)} – ${time(p.time + step)}<br>Sales: ${money(p.sales)}<br>Deposits: ${money(p.funding)}`;
    };
    $('plot').onpointerleave = () => (tip.hidden = true);
  }
  function recent() {
    const service = (x) =>
      /data/i.test(x)
        ? ['wifi', 'purple']
        : /airtime/i.test(x)
          ? ['phone', 'blue']
          : /deposit|credit|fund/i.test(x)
            ? ['arrow-down-left', 'mint']
            : /tv|cable/i.test(x)
              ? ['tv', 'rose']
              : ['zap', 'orange'];
    $('recent').innerHTML =
      `<div class="spread pad"><h2>Recent transactions</h2><a class="textlink" href="/admin/transactions">View all ${i('arrow-right', 16)}</a></div><div class="scroll"><table class="recent"><thead><tr>${['Service', 'Customer', 'Reference', 'Amount', 'Status', 'Date & time', ''].map((n) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${sample
        .slice(0, 7)
        .map((t) => {
          let [icon, tone] = service(t.type);
          return `<tr><td><a class="flex" href="/admin/transactions?id=${enc(t.id)}"><span class="square ${tone}">${i(icon, 16)}</span>${e(cap(t.type))}</a></td><td>${e(t.full_name || t.uid)}</td><td class="ref">${e(t.request_id || t.id)}</td><td><b>${money(t.amount_charged ?? t.amount)}</b></td><td>${badge(t.status)}</td><td>${date(t.created_at)}</td><td><a aria-label="View transaction" href="/admin/transactions?id=${enc(t.id)}">${i('chevron-right', 16)}</a></td></tr>`;
        })
        .join(
          '',
        )}</tbody></table>${sample.length ? '' : '<div class="empty">No transactions yet</div>'}</div>`;
  }
  async function ledger() {
    try {
      const r = await api('transactions?pageSize=200&sort=created_at:desc');
      sample = r.data;
      total = r.total;
      recent();
      $('trend').innerHTML =
        `<div class="spread"><h2>Transaction volume</h2><select aria-label="Chart window" id="range"><option value="24">Last 24 hours</option><option value="6">Last 6 hours</option><option value="1">Last hour</option><option value="168">Last 7 days</option></select></div><div class="flex keys">${dot('#6645f5', 'Sales')}${dot('#20b99d', 'Deposits')}</div><div id="plot"></div><small id="source"></small>`;
      $('range').onchange = chart;
      chart();
    } catch (err) {
      error($('trend'), err, ledger);
      $('recent').innerHTML = '';
    }
  }
  new ResizeObserver(() => {
    if ($('plot')) chart();
  }).observe($('trend'));
  async function overview() {
    const btn = $('reloadHome');
    btn.disabled = true;
    $('metrics').innerHTML = '<div class="panel loading">Loading account totals…</div>';
    $('insights').hidden = page === 'provider-balances';
    $('extraStats').innerHTML = '';
    let task = page !== 'provider-balances' ? ledger() : null;
    try {
      const d = await api('analysis'),
        u = d.userStats || {},
        p = d.providers || [];
      if (d.alerts?.hasIssues) $('alerts').classList.add('dot');
      else $('alerts').classList.remove('dot');
      if (page === 'provider-balances') {
        const currencies = [...new Set(p.filter((x) => x.status === 'ok').map((x) => x.currency))];
        $('metrics').innerHTML = currencies
          .map((c) =>
            tile(
              e(c) + ' funds',
              num(p.filter((x) => x.status === 'ok' && x.currency === c).reduce((a, x) => a + +x.balance, 0)),
              'Available providers',
              'wallet',
              'purple',
              'analysis',
            ),
          )
          .join('');
        $('extraStats').innerHTML =
          list(
            'Provider accounts',
            ['Provider', 'Services', 'Balance', 'Status'],
            p.map((x) => [
              e(x.name),
              e(x.role),
              x.status === 'ok' ? `${e(x.currency)} ${num(x.balance)}` : '—',
              badge(x.status === 'error' ? 'Offline' : x.low ? 'Low' : 'Healthy'),
            ]),
          ) +
          `<p class="hint">A failed balance check is not a zero balance. Low balance threshold: ${money(d.alerts?.threshold)}.</p>`;
        return;
      }
      $('metrics').innerHTML =
        tile(
          'Total customers',
          num(u.total),
          `<em>+${num(u.new_today)}</em> new today`,
          'users',
          'purple',
          'user',
        ) +
        tile(
          'Wallet balances',
          money(d.totalUserBalance),
          'Across all customers',
          'wallet',
          'mint',
          'manual-funding',
        ) +
        tile(
          'Orders today',
          num(d.totalOrdersToday),
          'Excluding deposits',
          'receipt-text',
          'blue',
          'transactions',
        ) +
        tile(
          'Deposits today',
          money(d.todayDeposits?.total),
          `${num(d.todayDeposits?.count)} deposits recorded`,
          'banknote',
          'orange',
          'transactions?type=deposit',
        );
      $('ring').innerHTML = statusRing(d.transactions);
      $('extraStats').innerHTML =
        page === 'analysis'
          ? `<div class="two">${list(
              'Highest wallet balances',
              ['Customer', 'Balance'],
              (d.topUsers || []).map((x) => [e(x.full_name), money(x.balance)]),
            )}${list(
              'Service activity today',
              ['Product', 'Status', 'Count'],
              Object.entries(d.orderBreakdown || {}).flatMap(([k, v]) =>
                Object.entries(v).map(([s, n]) => [e(k), badge(s), num(n)]),
              ),
            )}</div>` +
            facts({
              'Active in 7 days': num(u.active_last_7_days),
              'Completed sales today': money(d.todayRevenue),
            })
          : '';
    } catch (err) {
      $('metrics').innerHTML = '';
      error($('ring'), err, overview);
      if (page === 'provider-balances') error($('extraStats'), err, overview);
    } finally {
      await task;
      btn.disabled = false;
    }
  }
  $('reloadHome').onclick = overview;
  overview();
})();
