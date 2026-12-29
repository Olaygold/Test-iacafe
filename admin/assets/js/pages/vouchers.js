(() => {
  const { make, group, note, summary, money, toast } = Atlas,
    $ = (id) => document.getElementById(id);
  let page = 0,
    seq = 0;
  function grid(labels, rows) {
    if (!rows.length) return make('div', 'a-empty', 'No records found.');
    const table = make('table');
    const tr = table.createTHead().insertRow();
    labels.forEach((l) => tr.append(make('th', '', l)));
    const body = table.createTBody();
    for (const row of rows) {
      const el = body.insertRow();
      for (const value of row) el.append(make('td', '', value ?? '—'));
    }
    const wrap = group('a-scroll', table);
    wrap.tabIndex = 0;
    return wrap;
  }
  async function load() {
    const rev = ++seq;
    $('updates').replaceChildren(make('span', 'a-muted', 'Updating…'));
    try {
      const r = await fetch(
        '/api/admin/vouchers?' + new URLSearchParams({ page, q: $('orderFilter').value }),
        { headers: { Accept: 'application/json' } },
      );
      const d = await r.json();
      if (rev !== seq) return;
      if (!r.ok || !d.success) throw Error();
      $('updates').replaceChildren();
      $('totals').replaceChildren(
        ...d.counts.map((c) =>
          group(
            'a-card a-stack',
            make('h2', '', c.type === 'epin' ? 'Recharge' : 'Examination'),
            summary([
              ['Confirmed purchases', c.orders],
              ['Cards issued', c.issued],
            ]),
          ),
        ),
      );
      $('catalogue').replaceChildren(
        d.products
          ? grid(
              ['Product', 'Unit price', 'Availability'],
              d.products.map((x) => [x.card_name, money(x.user_price), x.availability]),
            )
          : note('Supplier catalogue unavailable.', 'warning'),
      );
      $('deliveries').replaceChildren(
        grid(
          ['Purchased', 'Reference', 'Product', 'Amount', 'Payment', 'Issued'],
          d.orders.map((x) => [
            new Date(x.created_at).toLocaleString('en-NG'),
            x.request_id,
            x.product,
            money(x.amount_charged || x.amount),
            x.status,
            x.issued,
          ]),
        ),
      );
      $('pageLabel').textContent = 'Page ' + (page + 1);
      $('prevDelivery').disabled = !page;
      $('nextDelivery').disabled = !d.more;
    } catch {
      if (rev === seq)
        $('updates').replaceChildren(
          note('Could not refresh delivery records. Check admin access and reload.', 'error'),
        );
    }
  }
  $('prevDelivery').onclick = () => {
    page--;
    load();
  };
  $('nextDelivery').onclick = () => {
    page++;
    load();
  };
  let timer;
  $('orderFilter').oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      page = 0;
      load();
    }, 300);
  };
  $('syncCatalogue').onclick = async function () {
    if (
      !(await Atlas.confirm(
        'Replace catalogue prices and availability with the latest supplier data?',
        'Sync catalogue',
      ))
    )
      return;
    this.disabled = true;
    try {
      const res = await fetch('/api/admin/vouchers/sync', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
      const d = await res.json();
      if (!res.ok || !d.success) throw Error();
      toast(d.count + ' products updated', 'success');
      await load();
    } catch {
      toast('Update not confirmed. Refresh the catalogue.', 'error');
    } finally {
      this.disabled = false;
    }
  };
  load();
})();
