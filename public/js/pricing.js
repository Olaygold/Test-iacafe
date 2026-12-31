(() => {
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
        const search = element('input', '');
        search.type = 'search';
        search.placeholder = 'Find a plan by size, type or validity';
        search.setAttribute('aria-label', 'Search data plans');
        const summary = element('p', '');
        summary.setAttribute('role', 'status');
        search.oninput = () => {
          let count = 0;
          for (const row of view.querySelectorAll('tbody tr')) {
            row.hidden = !row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
            if (!row.hidden) count++;
          }
          summary.textContent = count + ' matching plan' + (count === 1 ? '' : 's');
        };
        view.append(
          n,
          search,
          summary,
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
      if(key==='Cable'){view.append(display(['Service','Retail discount','API discount'],m.cable));return} if (key === 'Fees') {
        const fees = [['Ticket platform fee',m.ticket+'%'],['Withdrawal', `${ngn(m.withdrawal.flat)} up to ${ngn(m.withdrawal.threshold)}; ${m.withdrawal.percent}% above`], ['Airtime to cash',`${m.conversion.rate}% plus ${ngn(m.conversion.flat)} below ${ngn(m.conversion.threshold)}`], ['Wallet transfer',`${m.transfer}%`]];
        view.append(display(['Service','Charge'],fees));return;
      }
      if (key === 'ePINs') {
        const rows = Object.entries(m.epins_retail || {}).map(([amount, retail]) => [ngn(amount),ngn(retail),m.epins_api?.[amount]!=null ? ngn(m.epins_api[amount]):'—']);
        view.append(display(['Card value','Retail list price','API list price'],rows));return;
      }
      const items =
        key === 'Electricity' ? m.electricity_api_discounts_by_disco : m.airtime_api_discounts_by_network;
      const rows = Object.entries(items).map(([id, value]) => [
              names[id] || id.replace('-electric', '').toUpperCase(),
              (key === 'Electricity' ? m.electricity_discount_user : m.airtime_discount_user) + '%',
              value + '%',
            ]);
      if (key === 'Airtime') {
        const amount = element('input', '');
        amount.type = 'number';
        amount.min = '1';
        amount.max = '50000';
        amount.value = '1000';
        amount.setAttribute('aria-label', 'Airtime amount in naira');
        const label = element('label', 'Airtime amount (₦)');
        label.append(amount);
        const box = element('div', '');
        view.append(label, box);
        amount.oninput = () => {
          const value = Number(amount.value);
          if (!Number.isInteger(value) || value < 1 || value > 50000) {
            box.textContent = 'Enter a whole amount up to ₦50,000.';
            return;
          }
          box.replaceChildren(
            display(
              ['Network', 'Retail discount', 'API discount', 'You pay'],
              rows.map((row, i) => {
                const min = m.airtime_min_amounts?.[Object.keys(items)[i]] || 0;
                return [
                  ...row,
                  value < min
                    ? 'Min. ' + ngn(min)
                    : ngn(
                        value - Math.round((value * Math.round(m.airtime_discount_user * 100)) / 100) / 100,
                      ),
                ];
              }),
            ),
          );
        };
        amount.oninput();
        return;
      }
      view.append(display(['Service', 'Retail discount', 'API discount'], rows));
    } catch {
      if (current !== sequence) return;
      view.textContent = 'Prices are unavailable. ';
      const retry = element('button', 'Try again');
      retry.onclick = () => render(key, network);
      view.append(retry);
    }
  }
  for (const label of ['Airtime', 'Data', 'Electricity', 'Cable', 'ePINs', 'Fees']) {
    const b = element('button', label);
    b.onclick = () => render(label);
    tabs.append(b);
  }
  render('Airtime');
})();
