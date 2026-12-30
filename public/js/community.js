(() => {
  const $ = (id) => document.getElementById(id),
    money = (k) => (k / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
    params = new URLSearchParams(location.search);
  const note = (text) => {
    $('notice').textContent = text;
    if (text) $('notice').scrollIntoView({ block: 'nearest' });
  };
  const run = async (fn) => {
    note('');
    try {
      await fn();
    } catch (e) {
      note(e.message);
    }
  };
  async function api(path, body) {
    let r, d;
    try {
      r = await fetch('/api/community/' + path, {
        cache: 'no-store',
        ...(body
          ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });
      d = await r.json();
    } catch {
      throw Error('Could not confirm. Check your connection and history before retrying.');
    }
    if (!r.ok) throw Error(d.msg || 'Please try again later.');
    return d;
  }
  const show = (id, on) => {
    $(id).hidden = !on;
  };
  if ($('qrForm')) {
    let mode,
      revision = 0;
    const reset = () => {
      revision++;
      show('canvas', false);
      show('placeholder', true);
      show('save', false);
      $('save').removeAttribute('href');
      note('');
    };
    const select = (m) => {
      mode = m;
      reset();
      for (const b of document.querySelectorAll('[data-format]'))
        b.setAttribute('aria-pressed', b.dataset.format === mode);
      $('qrTitle').textContent = { link: 'Website link', text: 'Plain text', picture: 'Share a picture' }[m];
      for (const [id, k] of [
        ['url', 'link'],
        ['words', 'text'],
        ['picture', 'picture'],
        ['consent', 'picture'],
      ]) {
        $(id).disabled = m !== k;
        $(id).required = m === k;
      }
      show('urlLabel', m === 'link');
      show('wordsLabel', m === 'text');
      show('picLabel', m === 'picture');
      $('privacy').textContent =
        m === 'picture'
          ? 'Requires sign-in. Don’t upload private documents.'
          : 'Generated on your device. The contents are not uploaded.';
      $('generate').textContent = m === 'picture' ? 'Upload & generate QR' : 'Generate QR';
    };
    for (const b of document.querySelectorAll('[data-format]')) b.onclick = () => select(b.dataset.format);
    select('link');
    $('qrForm').oninput = reset;
    $('qrForm').onsubmit = (e) => {
      e.preventDefault();
      reset();
      const current = revision;
      run(async () => {
        $('generate').disabled = true;
        try {
          let value = $('words').value;
          if (mode === 'link') {
            const url = new URL($('url').value.trim());
            if (!['http:', 'https:'].includes(url.protocol))
              throw Error('Use a link starting with https:// or http://');
            value = url.href;
          }
          if (mode === 'picture') {
            const file = $('picture').files[0];
            if (!file || file.size > 8 * 1024 ** 2 || !/^image\/(jpeg|webp|png)$/.test(file.type))
              throw Error('Choose a JPEG, PNG or WebP up to 8 MB.');
            const img = await createImageBitmap(file),
              c = document.createElement('canvas'),
              scale = Math.min(1, 1200 / Math.max(img.width, img.height));
            c.width = Math.max(1, Math.round(img.width * scale));
            c.height = Math.max(1, Math.round(img.height * scale));
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            img.close();
            if (current !== revision) return;
            const { id } = await api('photo', { jpeg: c.toDataURL('image/jpeg', 0.73).split(',')[1] });
            value = location.origin + '/api/community/photo/' + id;
          }
          if (!value.trim() || new TextEncoder().encode(value).length > 1800)
            throw Error('Enter content up to 1,800 bytes.');
          if (current !== revision) return;
          await CafeQR.toCanvas($('canvas'), value, {
            width: 1024,
            margin: 4,
            errorCorrectionLevel: 'M',
            color: { dark: '#072E29', light: '#FFFFFF' },
          });
          if (current !== revision) return;
          $('save').href = $('canvas').toDataURL('image/png');
          show('placeholder', false);
          show('canvas', true);
          show('save', true);
        } finally {
          $('generate').disabled = false;
        }
      });
    };
    if (location.hash)
      try {
        $('url').value = decodeURIComponent(location.hash.slice(1));
        $('qrForm').requestSubmit();
      } catch {}
    return;
  }
  let tab,
    items = [],
    active,
    nonce,
    receipt = params.get('code') ? location.hash.slice(1) : '',
    selection = 0;
  const date = (v) => new Date(v).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  const display = (g) => (g.mode === 'draw' ? 'Random draw' : 'First come, first served');
  const el = (tag, text) => {
    const e = document.createElement(tag);
    e.textContent = text;
    return e;
  };
  async function mine() {
    const box = $('historyList');
    box.textContent = 'Loading…';
    const data = await api('mine');
    box.textContent = data.length ? '' : 'No hosted giveaways yet.';
    for (const g of data) {
      const card = el('article', ''),
        url = location.origin + '/giveaways?code=' + g.code,
        copy = el('button', 'Copy link'),
        qr = el('a', 'Save QR'),
        share = el('button', 'Share');
      copy.onclick = () =>
        run(async () => {
          await navigator.clipboard.writeText(url);
          copy.textContent = 'Copied';
        });
      share.onclick = () => run(() => navigator.share({ title: 'IA Café giveaway', url }));
      qr.href = '/qr#' + encodeURIComponent(url);
      card.append(
        el('h3', g.label),
        el('code', g.code),
        el('p', `${display(g)} · ${g.closed ? 'Closed' : 'Closes'} ${date(g.ends)}`),
        el(
          'p',
          `${g.joined} entries · ${g.delivered}/${g.slots} delivered · ${g.checking} verifying · ${g.failed} failed`,
        ),
        el('p', `${money(g.unit * g.slots)} reserved · ${money(g.unit * g.returned)} returned`),
      );
      const line = el('div', '');
      line.className = 'clubline';
      line.append(copy, qr);
      if (navigator.share) line.append(share);
      const shared = el('input', '');
      shared.value = url;
      shared.readOnly = true;
      shared.setAttribute('aria-label', 'Share link');
      shared.onclick = () => shared.select();
      card.append(shared, line);
      box.append(card);
    }
  }
  const current = () => items.find((x) => x.key === $('item').value);
  function quote() {
    const p = current(),
      face = Number($('amount').value),
      slots = Number($('slots').value);
    if (!p) return;
    const unit = p.price ?? face * 100 - Math.round((face * Math.round(p.rate * 100)) / 100);
    $('cost').textContent = money(unit * slots);
    $('breakdown').textContent =
      `${slots} × ${money(unit)}${p.rate != null ? ' · ' + p.rate + '% discount' : ''}`;
    return {
      face,
      slots,
      unit,
      key: p.key,
      label: p.label,
      mode: $('mode').value,
      ends: new Date($('ends').value).toISOString(),
    };
  }
  function products() {
    const air = $('kind').value === 'airtime';
    show('amountLabel', air);
    $('amount').disabled = !air;
    $('item').replaceChildren(
      ...items
        .filter((p) => p.kind === $('kind').value)
        .map((p) => new Option(p.label + (p.price ? ' · ' + money(p.price) : ''), p.key)),
    );
    quote();
  }
  async function open(t) {
    const serial = ++selection;
    tab = t;
    note('');
    for (const b of document.querySelectorAll('[data-tab]'))
      b.setAttribute('aria-pressed', b.dataset.tab === t);
    for (const k of ['join', 'host', 'mine', 'member']) show(k, k === t);
    if (t === 'join') return;
    show('setup', false);
    const d = await api('options' + (t === 'mine' ? '?session=1' : ''));
    if (serial !== selection) return;
    if (!d.signedIn) {
      show(t, false);
      show('member', true);
      return;
    }
    if (t === 'mine') return mine();
    items = d.items;
    if(d.hosting===false){$('availability').textContent='New giveaways are paused. You can still check existing prizes.';return;}
    $('slots').max=d.slots||100;$('slots').value=Math.min(+$('slots').value,+$('slots').max);
    $('setup').dataset.budget=d.budget||1000000;
    $('availability').textContent = items.length
      ? `Up to ${$('slots').max} winners and ${money(+$('setup').dataset.budget*100)} per giveaway.`
      : 'No prizes available right now. Check back later.';
    if (!items.length) return;
    show('setup', true);
    for (const o of $('kind').options) o.disabled = !items.some((p) => p.kind === o.value);
    $('kind').value = items[0].kind;
    const end = new Date(Date.now() + 86400000);
    $('ends').value = new Date(+end - end.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    products();
  }
  for (const b of document.querySelectorAll('[data-tab]'))
    b.onclick = () => {
      history.replaceState(
        null,
        '',
        '?tab=' + b.dataset.tab + (receipt && active ? '&code=' + active.code + '#' + receipt : ''),
      );
      run(() => open(b.dataset.tab));
    };
  $('kind').onchange = products;
  $('setup').oninput = () => {
    try {
      quote();
    } catch {}
  };
  $('reload').onclick = () => run(mine);
  $('setup').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const order = quote(),
        btn = e.target.querySelector('button');
      if(order.unit*order.slots>Number($('setup').dataset.budget)*100)throw Error('Reduce the number of winners or prize amount.');
      btn.disabled = true;
      try {
        if (
          !(await Atlas.confirm(
            `${current().label}${current().kind === 'airtime' ? ' ₦' + order.face : ''} · ${display(order)}\n${$('breakdown').textContent}\nCloses ${date(order.ends)}\nReserve ${$('cost').textContent} now?`,
            'Confirm giveaway',
          ))
        )
          return;
        const signature = JSON.stringify(order);
        if (nonce?.signature !== signature) nonce = { signature, id: crypto.randomUUID() };
        const pin = $('pin').value;
        $('pin').value = '';
        await api('host', { ...order, pin, nonce: nonce.id });
        nonce = null;
        history.replaceState(null, '', '?tab=mine');
        await open('mine');
        document.getElementById('mine').scrollIntoView({ block: 'start' });
      } finally {
        btn.disabled = false;
      }
    });
  };
  $('code').oninput = () => {
    show('detail', false);
    show('result', false);
    active = null;
    receipt = '';
    history.replaceState(null, '', location.pathname);
  };
  $('lookup').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const code = $('code').value.trim().toUpperCase();
      if (!/^[A-F0-9]{14}$/.test(code)) throw Error('Enter the 14-character code from your host.');
      const g = await api('gift/' + code);
      if (code !== $('code').value.trim().toUpperCase()) return;
      active = g;
      show('detail', true);
      $('prize').textContent = g.label;
      $('timing').textContent =
        `${display(g)} · ${g.slots} winner(s) · ${g.joined} joined · ${g.closed ? 'Closed' : 'Closes'} ${date(g.ends)}`;
      show('claim', !g.closed && !receipt);
      history.replaceState(null, '', '?code=' + code + (receipt ? '#' + receipt : ''));
    });
  };
  let timer;
  const result = (state) => {
    clearTimeout(timer);
    if(['entered','queued','checking'].includes(state)){
      const current=receipt;
      const poll=async()=>{if(!current||current!==receipt)return;try{if(!document.hidden){const d=await api('result/'+encodeURIComponent(current));if(receipt===current&&d.code===$('code').value.toUpperCase())return result(d.state)}}catch{}if(current===receipt)timer=setTimeout(poll,60000)};
      timer=setTimeout(poll,30000);
    }

    show('result', true);
    show('claim', false);
    $('outcome').textContent = {
      entered: 'Entered · Waiting for the draw',
      queued: 'You won · Delivery queued',
      checking: 'Delivery being verified',
      delivered: 'Prize delivered',
      failed: 'Delivery failed · Contact the host',
      missed: 'Draw complete · Not selected this time',
    }[state];
  };
  $('claim').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try {
        const code = active.code,
          phone = $('mobile').value;
        if (
          !(await Atlas.confirm(
            active.label + ' → ' + phone + '\nThe number cannot be changed.',
            'Confirm mobile number',
          ))
        )
          return;
        const d = await api('join', { code, phone });
        receipt = d.receipt;
        history.replaceState(null, '', '?code=' + code + '#' + receipt);
        result(d.state);
      } finally {
        btn.disabled = false;
      }
    });
  };
  $('refresh').onclick = () =>
    run(async () => {
      const d = await api('result/' + encodeURIComponent(receipt));
      if (d.code === $('code').value.toUpperCase()) result(d.state);
    });
  run(() => open(['mine', 'host'].includes(params.get('tab')) ? params.get('tab') : 'join'));
  if (params.get('code')) {
    $('code').value = params.get('code');
    $('lookup').requestSubmit();
    if (receipt) $('refresh').click();
  }
})();
