'use strict';
const view = document.querySelector('#rates'),
  tabs = document.querySelector('#tabs');
const ngn = (value) => Number(value).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
const names = { mtn: 'MTN', glo: 'Glo', '9mobile': '9mobile', airtel: 'Airtel' };
const element = (name, text) => {
  const el = document.createElement(name);
  el.textContent = text;
  return el;
};
function display(headers, rows) {
  const box = element('div', ''),
    table = element('table', '');
  box.className = 'gridbox';
  const header = table.createTHead().insertRow();
  for (const h of headers) header.append(element('th', h));
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((value, index) => {
      const cell = tr.insertCell();
      cell.textContent = value;
      cell.dataset.label = headers[index];
    });
  }
  box.append(table);
  return rows.length ? box : element('p', 'No available plans for this network.');
}
let sequence = 0;
async function render(key, network = 1) {
  const current = ++sequence;
  for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.textContent === key));
  view.textContent = 'Loading rates…';
  try {
    const url =
      key === 'Data' ? '/api/pricing/budget-data/plans?network_id=' + network : '/api/pricing/meta';
    const response = await fetch(url, { cache: 'no-store' }),
      data = await response.json();
    if (sequence !== current) return;
    if (!response.ok || !data.success) throw Error();
    view.replaceChildren();
    if (key === 'Data') {
      const n = element('nav', '');
      for (const [i, label] of ['MTN', 'Glo', '9mobile', 'Airtel'].entries()) {
        const b = element('button', label);
        b.setAttribute('aria-pressed', String(i + 1 === network));
        b.onclick = () => render('Data', i + 1);
        n.append(b);
      }
      view.append(
        n,
        display(
          ['Plan', 'Category', 'Validity', 'Retail', 'API'],
          data.items.map((p) => [
            p.name,
            p.data_type || '—',
            p.validity || '—',
            ngn(p.user_price),
            p.api_price ? ngn(p.api_price) : 'Unavailable',
          ]),
        ),
      );
      return;
    }
    const m = data.meta;
    if (key === 'Fees') {
      const fees = (c) => `${c.charge}%` + (c.flat ? ` + ${ngn(c.flat)} below ${ngn(c.threshold)}` : '');
      const w = m.withdrawal;
      view.append(
        display(
          ['Service', 'Charge'],
          [
            ['Airtime to cash · retail', fees(m.conversion_user)],
            ['Airtime to cash · API', fees(m.conversion_api)],
            ['Wallet transfer', m.transfer + '%'],
            ['Withdrawal', `${ngn(w.flat)} up to ${ngn(w.threshold)}; ${w.percent}% above that`],
          ],
        ),
      );
      return;
    }
    const items =
      key === 'Electricity' ? m.electricity_api_discounts_by_disco : m.airtime_api_discounts_by_network;
    const rows =
      key === 'ePINs'
        ? [['Recharge vouchers', m.epins_retail + '%', m.epins_api + '%']]
        : Object.entries(items).map(([id, value]) => [
            names[id] || id.replace('-electric', '').toUpperCase(),
            (key === 'Electricity' ? m.electricity_discount_user : m.airtime_discount_user) + '%',
            value + '%',
          ]);
    view.append(display(['Service', 'Retail discount', 'API discount'], rows));
  } catch {
    if (current !== sequence) return;
    view.textContent = 'Prices are unavailable. ';
    const retry = element('button', 'Try again');
    retry.onclick = () => render(key, network);
    view.append(retry);
  }
}
for (const label of ['Airtime', 'Data', 'Electricity', 'ePINs', 'Fees']) {
  const b = element('button', label);
  b.onclick = () => render(label);
  tabs.append(b);
}
render('Airtime');
