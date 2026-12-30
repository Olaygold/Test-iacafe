(() => {
const text = (tag, value, cls) => {
  const e = document.createElement(tag);
  e.textContent = value;
  if (cls) e.className = cls;
  return e;
};
const money = (n) => Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
function table(rows, edit, label = 'Edit') {
  if (!rows.length) return text('p', 'No matching records.', 'empty');
  const wrap = text('div', '', 'gridbox'),
    table = text('table', '');
  wrap.append(table);
  const keys = Object.keys(rows[0]);
  const header = table.createTHead().insertRow();
  for (const key of [...keys, ...(edit ? ['Action'] : [])])
    header.append(text('th', key.replaceAll('_', ' ')));
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const k of keys) {
      const v = row[k];
      let value = v ?? '—';
      if (v != null) {
        if (['created_at', 'oldest', 'latest', 'last_check', 'checked', 'ends'].includes(k))
          value = new Date(v).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' });
        else if (
          [
            'amount',
            'volume',
            'balance',
            'amount_charged',
            'discounts',
            'recorded_fees',
            'recorded_net',
            'matched_charges',
            'provider_cost',
            'commission',
            'contribution',
            'difference',
            'balance_after',
          ].includes(k)
        )
          value = money(v);
        else if (Array.isArray(v)) value = v.map((k) => names[k]).join(', ');
        else if (typeof v === 'object') value = JSON.stringify(v);
        else if (typeof v === 'boolean') value = v ? 'Yes' : 'No';
      }
      const cell = tr.insertCell();
      cell.dataset.label = k.replaceAll('_', ' ');
      cell.textContent = value;
      if (['outcome', 'status', 'setting'].includes(k) && typeof value === 'string') {
        const pill = text('span', value, 'ia-state');
        pill.dataset.kind =
          k === 'setting' ? (value === 'Blocked' ? 'failed' : 'pending') : IAState.tone(value);
        cell.replaceChildren(pill);
      }
    }
    if (edit) tr.insertCell().append(button(label, () => edit(row)));
  }
  return wrap;
}
const glyphs = {
  overview:
    '<svg aria-hidden="true" class="lucide lucide-layout-dashboard" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect width="7" height="9" x="3" y="3" rx="1" /> <rect width="7" height="5" x="14" y="3" rx="1" /> <rect width="7" height="9" x="14" y="12" rx="1" /> <rect width="7" height="5" x="3" y="16" rx="1" /> </svg>',
  orders:
    '<svg aria-hidden="true" class="lucide lucide-receipt-text" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13 16H8" /> <path d="M14 8H8" /> <path d="M16 12H8" /> <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" /> </svg>',
  customers:
    '<svg aria-hidden="true" class="lucide lucide-users-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 21a8 8 0 0 0-16 0" /> <circle cx="10" cy="8" r="5" /> <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" /> </svg>',
  rates:
    '<svg aria-hidden="true" class="lucide lucide-sliders-horizontal" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M10 5H3" /> <path d="M12 19H3" /> <path d="M14 3v4" /> <path d="M16 17v4" /> <path d="M21 12h-9" /> <path d="M21 19h-5" /> <path d="M21 5h-7" /> <path d="M8 10v4" /> <path d="M8 12H3" /> </svg>',
  team: '<svg aria-hidden="true" class="lucide lucide-shield-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /> <path d="m9 12 2 2 4-4" /> </svg>',
  audit:
    '<svg aria-hidden="true" class="lucide lucide-notebook-tabs" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M2 6h4" /> <path d="M2 10h4" /> <path d="M2 14h4" /> <path d="M2 18h4" /> <rect width="16" height="20" x="4" y="2" rx="2" /> <path d="M15 2v20" /> <path d="M15 7h5" /> <path d="M15 12h5" /> <path d="M15 17h5" /> </svg>',
  switches:
    '<svg aria-hidden="true" class="lucide lucide-toggle-right" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="15" cy="12" r="3" /> <rect width="20" height="14" x="2" y="5" rx="7" /> </svg>',
  finance:
    '<svg aria-hidden="true" class="lucide lucide-chart-column" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M3 3v16a2 2 0 0 0 2 2h16" /> <path d="M18 17V9" /> <path d="M13 17V5" /> <path d="M8 17v-3" /> </svg>',
  review:
    '<svg aria-hidden="true" class="lucide lucide-clock-3" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="M12 6v6h4" /> </svg>',
  api: '<svg aria-hidden="true" class="lucide lucide-code-xml" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="m18 16 4-4-4-4" /> <path d="m6 8-4 4 4 4" /> <path d="m14.5 4-5 16" /> </svg>',
  usage:
    '<svg aria-hidden="true" class="lucide lucide-activity" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" /> </svg>',
  deliveries:
    '<svg aria-hidden="true" class="lucide lucide-webhook" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" /> <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" /> <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" /> </svg>',
  social:
    '<svg aria-hidden="true" class="lucide lucide-rocket" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /> <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" /> <path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" /> <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" /> </svg>',
  wallet:
    '<svg aria-hidden="true" class="lucide lucide-wallet" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /> <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /> </svg>',
  success:
    '<svg aria-hidden="true" class="lucide lucide-circle-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="m16 9-5.5 5.5L8 12" /> </svg>',
  failed:
    '<svg aria-hidden="true" class="lucide lucide-circle-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="m15 9-6 6" /> <path d="m9 9 6 6" /> </svg>',
  pending:
    '<svg aria-hidden="true" class="lucide lucide-clock-3" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="M12 6v6h4" /> </svg>',
  returned:
    '<svg aria-hidden="true" class="lucide lucide-undo-2" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M9 14 4 9l5-5" /> <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11" /> </svg>',
  volume:
    '<svg aria-hidden="true" class="lucide lucide-arrow-left-right" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M8 3 4 7l4 4" /> <path d="M4 7h16" /> <path d="m16 21 4-4-4-4" /> <path d="M20 17H4" /> </svg>',
};
function overview(view, summary, activity) {
  const ledger = summary.ledger || {};
  const section = (name, cls) => {
    const node = text('section', '', cls);
    if (name) node.append(text('h2', name));
    return node;
  };
  const cards = section('', 'ops-kpis');
  const fmt = (n) => Number(n || 0).toLocaleString('en-NG');
  for (const [symbol, label, val, hint] of [
    ['wallet', 'Wallet liabilities', money(summary.liabilities), 'Customer balances'],
    ['customers', 'Customers', fmt(summary.users), fmt(summary.active_month) + ' active in 7 days'],
    ['orders', 'Transactions', fmt(ledger.orders), fmt(ledger.successful) + ' successful'],
    ['pending', 'Pending', fmt(ledger.pending), 'Pending or processing'],
  ]) {
    const card = section('', 'kpi');
    const h = text('div', label);
    h.insertAdjacentHTML('afterbegin', glyphs[symbol]);
    card.append(h, text('strong', val), text('small', hint));
    cards.append(card);
  }
  const charts = section('', 'visuals'),
    counts = section('Service activity', 'plot'),
    mix = section('Transaction status', 'plot');
  const totals = {};
  for (const row of activity) {
    const key = row.type || 'Other';
    totals[key] = (totals[key] || 0) + Number(row.orders);
  }
  const series = Object.entries(totals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  counts.append(text('p', 'Orders by service · today'));
  for (const [key, count] of series) {
    const row = text('div', '', 'plot-row');
    const bar = document.createElement('progress');
    bar.max = Math.max(series[0][1], 1);
    bar.value = count;
    bar.setAttribute('aria-label', key);
    row.append(text('span', key.replaceAll('_', ' ')), bar, text('b', fmt(count)));
    counts.append(row);
  }
  if (!series.length) counts.append(text('p', 'No activity in this period.'));
  const states = [
    ['successful', 'Successful'],
    ['pending', 'Pending'],
    ['returned', 'Reversed'],
    ['failed', 'Failed'],
  ];
  let offset = 0;
  const total = Number(ledger.orders) || 0;
  const body = section('', 'chart-body'),
    legend = section('', 'legend');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  const circle = (name, n, start) => {
    const el = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [attr, v] of Object.entries({
      cx: 60,
      cy: 60,
      r: 48,
      pathLength: 100,
      class: name,
      'stroke-dasharray': `${n} ${100 - n}`,
      'stroke-dashoffset': -start,
    }))
      el.setAttribute(attr, v);
    svg.append(el);
  };
  circle('base', 100, 0);
  for (const [key, name] of states) {
    const n = Number(ledger[key]) || 0;
    const pct = total ? Math.min(100 - offset, (100 * n) / total) : 0;
    circle(key, pct, offset);
    offset += pct;
    const row = text('div', name, key);
    row.append(text('b', fmt(n)));
    legend.append(row);
  }
  const rest = total - states.reduce((a, [k]) => a + Number(ledger[k] || 0), 0);
  if (rest > 0) {
    const row = text('div', 'Other', 'base');
    row.append(text('b', fmt(rest)));
    legend.append(row);
  }
  const ring = section('', 'donut');
  const label = text(
    'strong',
    total ? ((100 * Number(ledger.successful || 0)) / total).toFixed(1) + '%' : '—',
  );
  label.append(text('small', 'Success'));
  ring.append(svg, label);
  body.append(ring, legend);
  mix.append(text('p', 'All transactions'), body);
  charts.append(counts, mix);
  view.append(cards,charts,text('h2','Service activity · today'),table(activity));
}
const $=id=>document.getElementById(id),view=$('view'),notice=$('notice'),reload=text('button','Refresh');
$('title').textContent='Overview';$('actions').append(reload);reload.onclick=load;
function counts(group){const totals={orders:0,successful:0,pending:0,returned:0,failed:0};
 for(const [status,n] of Object.entries(group)){const count=Number(n);if(!Number.isFinite(count))continue;totals.orders+=count;
 const k={success:'successful',pending:'pending',refunded:'returned',reversed:'returned',failed:'failed'}[IAState.tone(status)];if(k)totals[k]+=count;}
 return totals;}
async function load(){reload.disabled=true;notice.textContent='Loading overview…';try{
 const r=await fetch('/api/admin/analysis',{cache:'no-store'}),d=await r.json();
 if(!r.ok||!d.success||!d.userStats||!d.transactions||d.totalUserBalance==null)throw Error();
 const summary={users:d.userStats.total,active_month:d.userStats.active_last_7_days,liabilities:d.totalUserBalance,ledger:counts(d.transactions)};
 const activity=Object.entries(d.orderBreakdown||{}).map(([type,g])=>({type,...counts(g)}));
 view.replaceChildren();overview(view,summary,activity);notice.textContent='';
 }catch{notice.textContent='Overview unavailable. Check your admin session and refresh.'}finally{reload.disabled=false}}
load();})();
