(() => {
  const { make, group, btn, link, summary, money, note, toast, copy, dialog } = Atlas;
  const $ = (id) => document.getElementById(id),
    exam = document.querySelector('ia-navigation').dataset.page === 'exam';
  const date = (v) => new Date(v).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  const success = (s) => /^(success|successful|completed|delivered)$/i.test(s);
  const post = (body) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  let selected,
    rate,
    network = 'mtn',
    page = 0,
    revision = 0,
    locked = false,
    delivery;
  const nav = $('libraryBtn');
  function locationMode() {
    const active = location.hash === '#library';
    $('shop').hidden = active;
    nav.setAttribute('aria-pressed', String(active));
    for (const a of document.querySelectorAll('.a-tabs a')) {
      if (!active && a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }
  nav.onclick = () => {
    location.hash = 'library';
    locationMode();
    $('orderSearch').focus();
  };
  window.addEventListener('hashchange', locationMode);
  locationMode();
  function choices(options, change) {
    const row = make('div', 'pin-choices');
    for (const [text, v] of options) {
      const b = btn(
        text,
        () => {
          for (const c of row.children) c.setAttribute('aria-pressed', String(c === b));
          change(v);
        },
        'line',
      );
      b.setAttribute('aria-pressed', String(!row.children.length));
      row.append(b);
    }
    return row;
  }
  function product() {
    const q = $('quantity').valueAsNumber;
    if (!selected || !$('quantity').checkValidity()) return null;
    const price = +selected.price;
    const discount = exam ? 0 : (Math.round(price * rate) * q) / 100;
    const total = (Math.round(price * 100) * q - Math.round(discount * 100)) / 100;
    const rows = [
      ['Product', selected.name],
      ['Unit price', money(price)],
      ['Quantity', q],
      ['Delivery', 'My PINs'],
    ];
    if (!exam) {
      rows.push(['Initial hold', money(price * q)], ['Discount', money(discount)]);
      if ($('emailCopy').value.trim()) rows.push(['PDF copy', $('emailCopy').value.trim()]);
    }
    rows.push([exam?'Total debit':'Estimated debit', money(total), true]);
    return { rows, q, total };
  }
  function quote() {
    const p = product();
    $('review').disabled = !p || locked;
    $('quote').replaceChildren(
      p
        ? summary(p.rows)
        : make(
            'p',
            'a-muted',
            selected
              ? 'Enter a whole quantity from 1 to ' + $('quantity').max + '.'
              : 'Select a product to see your total.',
          ),
    );
  }
  async function catalogue() {
    const box = $('productList');
    box.replaceChildren(make('div', 'a-loading', 'Loading products…'));
    try {
      let d=exam?{}:(await (await fetch('/api/pricing/meta',{cache:'no-store'})).json()).meta;
      if(exam){const res=await fetch('/exampins/products',{cache:'no-store'});if(!res.ok)throw Error();d=await res.json();}
      box.replaceChildren();
      if (exam) {
        if (!d.success || !Array.isArray(d.products)) throw Error();
        const items = d.products.filter(
          (x) => x.card_type_id != null && x.in_stock !== false && +x.price > 0,
        );
        $('catalogueState').textContent = items.length + ' available';
        if (!items.length)
          box.append(make('div', 'a-empty', 'No examination products in stock. Check again later.'));
        for (const it of items) {
          const b = btn(
            '',
            () => {
              for (const c of box.querySelectorAll('button')) c.setAttribute('aria-pressed', String(c === b));
              selected = { ...it, name: it.card_name };
              quote();
            },
            'line',
          );
          b.classList.add('pin-choice');
          b.setAttribute('aria-pressed', 'false');
          b.append(
            group(
              'a-stack',
              make('strong', '', it.card_name),
              make('span', 'a-muted', 'Exam voucher · ' + (it.availability || 'Available')),
            ),
            make('b', '', money(it.price)),
          );
          box.append(b);
        }
      } else {
        rate = Number(d.rate);
        if (d.rate == null || !Number.isFinite(rate) || rate < 0 || rate >= 100) throw Error();
        $('catalogueState').textContent = rate + '% estimated discount';
        const nets = { mtn: 'MTN', airtel: 'Airtel', glo: 'Glo', '9mobile': '9mobile' };
        let price = 100;
        function change() {
          selected = { price, name: nets[network] + ' recharge' };
          quote();
        }
        box.append(
          choices(
            Object.entries(nets).map(([k, v]) => [v, k]),
            (n) => {
              network = n;
              change();
            },
          ),
          make('h3', '', 'Card value'),
          choices(
            [100, 200, 500, 1000].map((n) => ['₦' + n, n]),
            (n) => {
              price = n;
              change();
            },
          ),
        );
        change();
      }
    } catch {
      $('catalogueState').textContent = 'Unavailable';
      box.replaceChildren(
        note('Prices could not be verified. Previous purchases are still listed below.', 'warning'),
        btn('Retry', catalogue, 'line'),
      );
    }
    quote();
  }
  for (const n of [1, 5, 10, 25])
    $('presets').append(
      btn(
        '× ' + n,
        () => {
          $('quantity').value = n;
          quote();
        },
        'soft',
      ),
    );
  $('quantity').oninput = quote;
  if ($('emailCopy')) $('emailCopy').onchange = quote;
  function wallet() {
    const field = make('label', 'a-field', 'Wallet PIN');
    const input = make('input');
    Object.assign(input, {
      type: 'password',
      required: true,
      inputMode: 'numeric',
      maxLength: 4,
      pattern: '[0-9]{4}',
      autocomplete: 'off',
      placeholder: '4 digits',
    });
    field.append(input);
    return { field, input };
  }
  function outcome(kind, heading, text, ref) {
    const box = group('a-stack', note(text, kind));
    if (ref) box.append(summary([['Reference', ref]]));
    const d = dialog({ title: heading, content: box, cancel: 'Close' });
    box.append(
      btn('Check My PINs', () => {
        d.close();
        $('orderSearch').value = ref || '';
        $('kind').value = '';
        page = 0;
        nav.click();
        load();
      }),
    );
  }
  $('review').onclick = () => {
    const p = product();
    if (!p || locked) return;
    const { field, input } = wallet();
    if (!exam && !$('emailCopy').reportValidity()) return;
    const plans = {mtn:[1010,1011,1012,1013],airtel:[1040,1041,1042,1043],glo:[1020,1021,1022,1023],'9mobile':[1030,1031,1032,1033]};
    const body = exam ? {request_id:crypto.randomUUID(),unit_price:selected.price,card_type_id:selected.card_type_id,quantity:p.q} : {
      quoted_rate:rate,service_id:network,value:selected.price,plan_type:plans[network][[100,200,500,1000].indexOf(selected.price)],
      quantity:p.q,business_name:$('business').value.trim()||undefined,layout:'A4',pins_per_sheet:40,email:$('emailCopy').value.trim()||undefined
    };
    dialog({
      title: 'Confirm purchase',
      description: 'Paid from your IA Café wallet',
      content: group('a-stack', summary(p.rows), field),
      action: 'Pay ' + money(p.total),
      submit: async (api) => {
        if (locked) return;
        locked = true;
        quote();
        const data = post({ ...body, pin: input.value });
        input.value = '';
        api.heading.textContent = 'Processing payment';
        api.body.replaceChildren(make('p', 'a-loading', 'Checking your order. Please wait…'));
        let response,
          d = {};
        try {
          response = await Atlas.checkout(exam ? '/exampins/purchase' : '/api/epins/purchase', data);
          d = (await response.json()) || {};
        } catch {}
        api.el.close();
        const ref = d.trx?.request_id || d.request_id;
        const status = d.trx?.status || d.status || (exam && d.success && d.stored>0 ? 'success' : undefined);
        if (response?.ok && response.status !== 202 && d.success === true && success(status) && ref) {
          locked = false;
          outcome(
            'success',
            'Purchase confirmed',
            'Open My PINs to check delivery and unlock your cards.' +
              (body.email
                ? d.emailed
                  ? ' Email accepted for delivery.'
                  : ' Email delivery was not confirmed.'
                : ' '),
            ref,
          );
          Common.loadDashboardPieces();
        } else if (
          !response ||
          response.status >= 500 ||
          response.status === 202 ||
          (response.status === 409 && ref) ||
          /pending|processing|duplicate/i.test(status) ||
          (response.ok && !/failed|refunded/i.test(status))
        ) {
          outcome(
            'warning',
            'Check order status',
            'Delivery is not confirmed. Do not pay again. Check My PINs or contact support.',
            ref,
          );
        } else {
          locked = false;
          outcome(
            'error',
            status === 'refunded' ? 'Refund recorded' : 'Purchase not completed',
            d.msg || 'Check the order in history before submitting again.',
            ref,
          );
          if (response.status === 409) {
            selected = null;
            catalogue();
          }
        }
        quote();
        page = 0;
        load();
      },
    });
  };
  const cardText = (v, i) =>
    [`${i + 1}. PIN: ${v.pin}`, v.serial != null ? 'Serial: ' + v.serial : ''].filter(Boolean).join('\n');
  function reveal(order, cards) {
    const box = make('div', 'a-stack');
    const dlg = dialog({
      title: 'Your PINs',
      content: box,
      cancel: 'Lock cards',
      onClose: () => {
        clearTimeout(expire);
        box.replaceChildren();
        cards.length = 0;
        delivery = null;
      },
    });
    delivery = dlg;
    const expire = setTimeout(dlg.close, 120000);
    box.append(
      note('Private delivery · Locks in 2 minutes or when you leave this page.'),
      summary([
        ['Product', order.product],
        ['Purchased', date(order.created_at)],
        ['Reference', order.request_id],
        ['Delivered', cards.length],
      ]),
    );
    if (cards.length > 1)
      box.append(btn('Copy all PINs & serials', () => copy(cards.map(cardText).join('\n')), 'soft'));
    cards.forEach((v, i) => {
      const row = group('a-stack pin-slip', make('strong', 'a-label', `Card ${i + 1} of ${cards.length}`));
      for (const [label, value] of [
        ['PIN', v.pin],
        ['Serial', v.serial],
      ])
        if (value != null && value !== '')
          row.append(
            group(
              'a-row',
              group('a-stack', make('small', 'a-muted', label), make('code', '', value)),
              btn('Copy ' + label, () => copy(String(value)), 'line'),
            ),
          );
      if (v.instruction) row.append(make('small', 'a-muted', v.instruction));
      box.append(row);
    });
    if (order.type === 'exampin') {
      box.append(btn('Print cards', () => window.print(), 'line'));
      dlg.el.classList.add('print-pins');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) delivery?.close();
  });
  addEventListener('pagehide', () => {
    delivery?.close();
    document.querySelectorAll('input[type=password]').forEach((i) => (i.value = ''));
  });
  function detail(o) {
    const { field, input } = wallet();
    const available = success(o.status) && o.issued > 0;
    const area = group(
      'a-stack',
      summary([
        ['Product', o.product],
        ['Date', date(o.created_at)],
        ['Reference', o.request_id],
        ['Payment', o.status],
        ['Quantity', o.type === 'epin' ? o.quantity : o.units],
        ['Delivered', available ? o.issued : null],
        ['Amount', money(o.amount_charged || o.amount)],
      ]),
    );
    if (available) {area.append(field);}
    else
      area.append(
        note(
          /pending|processing/i.test(o.status)
            ? 'Processing. Check back before placing another order.'
            : 'No confirmed delivery available. Contact support with your reference.',
          'warning',
        ),
        link('Get help', '/support'),
      );
    const api = dialog({
      title: available ? 'View delivery' : 'Order details',
      content: area,
      cancel: 'Close',
      action: available ? 'View PINs' : null,
      submit: async (a) => {
        const ref=encodeURIComponent(o.request_id);
        const cards=[];
        if(o.type==='exampin'){
          if(!input.reportValidity())return;const pin=input.value;input.value='';const res=await fetch('/exampins/view/'+ref,post({pin})),d=await res.json();
          if(!res.ok||!d.success||!d.cards?.length)return a.error(d.msg||'No cards available.');
          for(const c of d.cards)cards.push({...c,serial:c.serial_no});
        }else{
          if(!input.reportValidity())return;
          const pin=input.value;input.value='';
          const res=await fetch('/api/epins/request/'+ref,{cache:'no-store'}),d=await res.json();
          if(!res.ok||!d.success||!d.vouchers?.length)return a.error(d.msg||'No cards available.');
          for(const v of d.vouchers){
            if(document.hidden||!a.el.open)return;
            const r=await fetch('/api/epins/reveal',post({voucher_id:Number(v.id),pin})),card=await r.json();
            if(!r.ok||!card.success||!card.pin)return a.error(card.msg||'Could not reveal this card.');
            cards.push({pin:card.pin,serial:v.serial,instruction:v.load_pin});
          }
        }
        a.el.close();if(!document.hidden)reveal(o,cards);
      },
    });
    if (!available || o.type !== 'epin') return;
    const size = make('select');
    size.setAttribute('aria-label', 'Paper size');
    for (const s of ['A4', 'A5', 'A6']) size.append(new Option(s, s));
    const count = make('input');
    Object.assign(count, { type: 'number', min: '1', max: '80', value: '40', required: true });
    count.setAttribute('aria-label', 'Cards per sheet');
    area.append(
      make('small', 'a-muted', 'Optional PDF · Paper size and cards per sheet'),
      group('a-grid', size, count),
    );
    const actions = group('a-row');
    for (const mode of ['pdf', 'email']) {
      const b = btn(
        mode === 'pdf' ? 'Download PDF' : 'Email to account',
        () => {
          if (!input.reportValidity() || !count.reportValidity()) return;
          api.run(async (a) => {
            const r = await fetch(
              '/api/epins/' + mode,
              post({
                pin: input.value,
                request_id: o.request_id,
                layout: size.value,
                per_sheet: +count.value,
              }),
            );
            input.value = '';
            if (!r.ok) return a.error('Check your PIN and delivery settings.');
            if (mode === 'pdf' && r.headers.get('content-type')?.includes('application/pdf')) {
              const url = URL.createObjectURL(await r.blob());
              const file = link('Download', url);
              file.download = 'IA-Cafe-recharge.pdf';
              file.click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            } else if (mode === 'email' && (await r.json()).success)
              toast('Email accepted for delivery', 'success');
            else a.error('Delivery unavailable.');
          }, b);
        },
        'line',
      );
      actions.append(b);
    }
    area.append(actions);
  }
  async function load() {
    const id = ++revision,
      box = $('orders');
    box.replaceChildren(make('div', 'a-loading', 'Loading purchases…'));
    $('pages').replaceChildren();
    try {
      const kind=$('kind').value,term=$('orderSearch').value.toLowerCase().trim();
      const orders=[];
      async function get(path){const r=await fetch(path,{cache:'no-store'}),j=await r.json();if(!r.ok||!j.success)throw Error();return j;}
      if(kind!=='exampin'){
        const j=await get('/api/epins/transactions?limit=100&offset=0');
        for(const o of j.transactions||[])orders.push({...o,type:'epin',issued:success(o.status)?Number(o.quantity):0});
      }
      if(kind!=='epin'){
        const j=await get('/exampins/my-pins?limit=30');
        for(const g of j.grouped||[])orders.push({type:'exampin',product:g.card_name,request_id:g.request_id,created_at:g.created_at,status:g.status,amount_charged:g.amount_charged,units:g.quantity,issued:g.issued});
      }
      const filtered=orders.filter(o=>[o.product,o.service_id,o.request_id,o.status].join(' ').toLowerCase().includes(term)).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
      const d={orders:filtered.slice(page*10,page*10+10),more:filtered.length>(page+1)*10};
      if(id!==revision)return;
      box.replaceChildren();
      if (!d.orders.length) box.append(make('div', 'a-empty', 'No matching PIN purchases.'));
      for (const o of d.orders) {
        const b = btn('', () => detail(o), 'line');
        b.classList.add('pin-choice');
        const pill = make('span', 'a-pill', success(o.status) && o.issued ? o.issued + ' ready' : o.status);
        pill.dataset.tone =
          success(o.status) && o.issued ? 'success' : /failed|rejected/i.test(o.status) ? 'error' : 'warning';
        b.append(
          group(
            'a-stack',
            make('strong', '', o.product || o.type),
            make('small', 'a-muted', date(o.created_at)),
            make('small', 'a-muted', o.request_id),
          ),
          group(
            'a-stack',
            pill,
            make('span', '', money(o.amount_charged || o.amount)),
            make('small', '', success(o.status) && o.issued ? 'Unlock →' : 'Details →'),
          ),
        );
        box.append(b);
      }
      if (page || d.more) {
        const prev = btn(
            'Previous',
            () => {
              page--;
              load();
            },
            'line',
          ),
          next = btn(
            'Next',
            () => {
              page++;
              load();
            },
            'line',
          );
        prev.disabled = !page;
        next.disabled = !d.more;
        $('pages').append(prev, make('span', '', 'Page ' + (page + 1)), next);
      }
    } catch {
      if (id === revision)
        box.replaceChildren(note('Could not load purchases. Use Refresh to try again.', 'warning'));
    }
  }
  let timer;
  $('orderSearch').oninput = () => {
    clearTimeout(timer);
    page = 0;
    timer = setTimeout(load, 300);
  };
  $('kind').onchange = () => {
    page = 0;
    load();
  };
  $('refreshOrders').onclick = load;
  Common.loadDashboardPieces();
  catalogue();
  load();
})();
