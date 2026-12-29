/* ═══════════════════════════════════════════════════════════════
   IA-Café · Exam PINs Controller
   File: public/js/exampins.js
   Version: 4.0.0 — Order grouping · Exam-only vault · Live status
   ═══════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  /* ─── 1. STATE ────────────────────────────────────────────── */
  const S = {
    balance: 0,
    product: null,
    qty: 1,
    products: [],
    transactions: [],
    vault: {}, // pinId -> pin object
    orders: [], // grouped orders
    lastPurchase: null,
    busy: false,
  };

  /* ─── 2. DOM HELPERS ──────────────────────────────────────── */
  const $ = (id) => document.getElementById(id);
  const on = (el, ev, fn) => el && el.addEventListener(ev, fn);

  const setText = (id, v) => {
    const e = $(id);
    if (e) e.textContent = v;
  };
  const setHTML = (id, v) => {
    const e = $(id);
    if (e) e.innerHTML = v;
  };

  const openOverlay = (id) => {
    const el = $(id);
    if (!el) {
      console.error(`[Overlay] #${id} not found`);
      return false;
    }
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    return true;
  };

  const closeOverlay = (id) => {
    const el = $(id);
    if (!el) return;
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
    if (!document.querySelector('.ia-overlay.open')) {
      document.body.style.overflow = '';
    }
  };

  /* ─── 3. FORMATTERS ───────────────────────────────────────── */
  const money = (v) =>
    '₦' +
    (parseFloat(v) || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const fdate = (d) => {
    if (!d) return '—';
    const t = new Date(d);
    if (isNaN(t)) return '—';
    return t.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  };

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const theme = (name) => {
    const n = String(name || '').toLowerCase();
    if (n.includes('waec')) return { cls: 'waec', icon: 'bi-award-fill', label: 'WAEC' };
    if (n.includes('neco')) return { cls: 'neco', icon: 'bi-award', label: 'NECO' };
    if (n.includes('nabteb')) return { cls: 'nabteb', icon: 'bi-bookmark-star-fill', label: 'NABTEB' };
    if (n.includes('jamb')) return { cls: 'jamb', icon: 'bi-mortarboard-fill', label: 'JAMB' };
    if (n.includes('nbais')) return { cls: 'other', icon: 'bi-journal-text', label: 'NBAIS' };
    return { cls: 'other', icon: 'bi-journal-bookmark-fill', label: 'EXAM' };
  };

  /* Normalise status so "processing" renders as pending-ish but
     "success" always wins */
  const statusClass = (s) => {
    const v = String(s || '').toLowerCase();
    if (v === 'success' || v === 'successful' || v === 'completed') return 'success';
    if (v === 'refunded') return 'refunded';
    if (v === 'failed' || v === 'declined') return 'failed';
    return 'pending';
  };

  const statusLabel = (s) => {
    const v = statusClass(s);
    return v === 'success'
      ? 'Success'
      : v === 'refunded'
        ? 'Refunded'
        : v === 'failed'
          ? 'Failed'
          : 'Pending';
  };

  /* ─── 4. CLIPBOARD ────────────────────────────────────────── */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.classList.add('clipboard-staging');
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      console.error('[Clipboard]', e);
      return false;
    }
  }

  /* ─── 5. TOAST ────────────────────────────────────────────── */
  let toastT = null;
  function toast(title, msg, type = 'success') {
    const el = $('toastNotification');
    if (!el) return;
    setText('toastTitle', title);
    setText('toastMessage', msg);
    el.className = `toast-notification show ${type}`;
    const ic = $('toastIcon');
    if (ic)
      ic.className =
        type === 'success'
          ? 'bi bi-check-circle-fill'
          : type === 'error'
            ? 'bi bi-exclamation-triangle-fill'
            : 'bi bi-info-circle-fill';
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('show'), 5000);
  }

  /* ─── 6. DATA LOADERS ─────────────────────────────────────── */
  async function loadDashboard() {
    try {
      const r = await fetch('/api/dashboard?t=' + Date.now(), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const d = await r.json();
      if (!d.success) return;

      S.balance = parseFloat(d.user.balance) || 0;
      setHTML('userNameHeader', `<i class="bi bi-person-circle"></i> ${esc(d.user.full_name)}`);
      setText('walletHeader', money(S.balance));
      setText('heroBalance', money(S.balance));

      /* ✅ Only exampin transactions */
      S.transactions = (d.transactions || []).filter(
        (t) => String(t.type || '').toLowerCase() === 'exampin',
      );
      setText('statTxCount', S.transactions.length);
      renderRecent();
    } catch (e) {
      console.error('[Dashboard]', e);
    }
  }

  async function loadProducts() {
    try {
      const r = await fetch('/exampins/products', { credentials: 'same-origin' });
      const d = await r.json();

      if (d.success && Array.isArray(d.products) && d.products.length) {
        S.products = d.products;
        renderProducts(S.products);
        setText('statProducts', S.products.length);
        setText('statInStock', S.products.filter((p) => p.in_stock).length);
      } else {
        renderProductsEmpty('bi-inbox', 'No cards available', 'Please check back shortly');
        setText('statProducts', 0);
        setText('statInStock', 0);
      }
    } catch (e) {
      console.error('[Products]', e);
      renderProductsEmpty('bi-wifi-off', 'Connection error', 'Could not load products');
    }
  }

  /* ✅ Vault: exam pins only, grouped by order */
  async function loadVault() {
    const grid = $('pinsPortfolioGrid');
    if (!grid) return;

    try {
      const r = await fetch('/exampins/my-pins?limit=30&t=' + Date.now(), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const d = await r.json();

      const orders = Array.isArray(d.grouped) ? d.grouped : [];
      S.orders = orders;
      S.vault = {};

      if (!d.success || !orders.length) {
        setText('vaultCount', '0 Orders');
        grid.innerHTML = `
          <div class="empty-state">
            <i class="bi bi-safe"></i>
            <h6>Your Vault is empty</h6>
            <p>Purchased exam cards will appear here as printable slips</p>
          </div>`;
        return;
      }

      const totalPins = orders.reduce((s, o) => s + o.pins.length, 0);
      setText(
        'vaultCount',
        `${orders.length} Order${orders.length > 1 ? 's' : ''} · ${totalPins} PIN${totalPins > 1 ? 's' : ''}`,
      );

      grid.innerHTML = orders
        .map((order) => {
          const t = theme(order.card_name);
          const qty = order.pins.length;
          const shortRef = String(order.request_id).slice(-8).toUpperCase();

          const pinsHTML = order.pins
            .map((p, idx) => {
              /* register in vault for copy/print/image/share */
              S.vault[p.id] = {
                id: p.id,
                pin: p.pin,
                serial_no: p.serial_no,
                card_name: order.card_name,
                created_at: order.created_at,
                request_id: order.request_id,
                index: idx + 1,
                total: qty,
              };

              return `
            <div class="voucher-middle" id="voucher-pin-${p.id}"
                 data-ui="sf12f83ca">
              <div class="v-field">
                <div class="v-label">
                  PIN ${idx + 1} of ${qty} · Serial
                </div>
                <div class="v-value-serial">${esc(p.serial_no)}</div>
              </div>
              <div class="v-field">
                <div class="v-label">Voucher PIN</div>
                <div class="v-pin-area"><div class="v-value-pin">${esc(p.pin)}</div></div>
              </div>
              <div class="v-actions" data-ui="s60d3bc16">
                <button class="v-action-btn" type="button" title="Copy PIN"
                        data-vact="copy"  data-vid="${p.id}"><i class="bi bi-copy"></i></button>
                <button class="v-action-btn" type="button" title="Print / PDF"
                        data-vact="print" data-vid="${p.id}"><i class="bi bi-printer"></i></button>
                <button class="v-action-btn" type="button" title="Save as Image"
                        data-vact="image" data-vid="${p.id}"><i class="bi bi-image"></i></button>
                <button class="v-action-btn" type="button" title="Share"
                        data-vact="share" data-vid="${p.id}"><i class="bi bi-share"></i></button>
              </div>
            </div>`;
            })
            .join('');

          return `
        <div class="pro-voucher-card ${t.cls}" id="order-card-${esc(order.request_id)}">
          <div class="voucher-top">
            <div class="voucher-logo">
              <div class="v-logo-icon ${t.cls}"><i class="bi ${t.icon}"></i></div>
              <div data-ui="s3922d326">
                <div class="v-type-name">${esc(t.label)} · ${qty} Card${qty > 1 ? 's' : ''}</div>
                <div class="v-sub-name">${esc(order.card_name)}</div>
              </div>
            </div>
            <span class="v-badge-brand">#${esc(shortRef)}</span>
          </div>

          ${pinsHTML}

          <div class="voucher-bottom" data-ui="s56f43562">
            <span class="v-date"><i class="bi bi-calendar3"></i> ${fdate(order.created_at)}</span>
            <div class="v-actions">
              <button class="v-action-btn" type="button" title="Copy all PINs in this order"
                      data-oact="copyall" data-oid="${esc(order.request_id)}">
                <i class="bi bi-clipboard-check"></i>
              </button>
              <button class="v-action-btn" type="button" title="Print all slips"
                      data-oact="printall" data-oid="${esc(order.request_id)}">
                <i class="bi bi-printer-fill"></i>
              </button>
            </div>
          </div>
        </div>`;
        })
        .join('');
    } catch (e) {
      console.error('[Vault]', e);
      grid.innerHTML = `
        <div class="empty-state">
          <i class="bi bi-wifi-off"></i>
          <h6>Could not load vault</h6>
          <p>Please refresh the page</p>
        </div>`;
    }
  }

  /* ─── 7. RENDERERS ────────────────────────────────────────── */
  function renderProductsEmpty(icon, title, sub) {
    setHTML(
      'cardsGrid',
      `
      <div class="empty-state">
        <i class="bi ${icon}"></i>
        <h6>${esc(title)}</h6>
        <p>${esc(sub)}</p>
      </div>`,
    );
  }

  function renderProducts(list) {
    const grid = $('cardsGrid');
    if (!grid) return;

    if (!list.length) {
      renderProductsEmpty('bi-search', 'No matches found', 'Try a different keyword');
      return;
    }

    grid.innerHTML = list
      .map((p) => {
        const t = theme(p.card_name);
        return `
      <div class="exam-card ${p.in_stock ? '' : 'out-of-stock'}" data-pid="${esc(p.card_type_id)}">
        <div class="card-top">
          <div class="card-icon-wrap ${t.cls}"><i class="bi ${t.icon}"></i></div>
          <span class="card-badge ${p.in_stock ? 'in-stock' : 'out'}">
            ${p.in_stock ? 'In Stock' : 'Out of Stock'}
          </span>
        </div>
        <div class="card-name">${esc(p.card_name)}</div>
        <div class="card-desc">Genuine ${esc(t.label)} scratch card · instant delivery to your vault.</div>
        <div class="card-divider"></div>
        <div class="card-price-row">
          <span class="card-price-label">Price per card</span>
          <div class="card-price">${money(p.price)}</div>
        </div>
        <button class="buy-btn" type="button" data-buy="${esc(p.card_type_id)}" ${p.in_stock ? '' : 'disabled'}>
          <i class="bi bi-cart-fill"></i> ${p.in_stock ? 'Buy Now' : 'Unavailable'}
        </button>
      </div>`;
      })
      .join('');
  }

  function renderRecent() {
    const el = $('recentList');
    if (!el) return;

    if (!S.transactions.length) {
      el.innerHTML = `
        <div class="empty-state" data-ui="s97ce7274">
          <i class="bi bi-receipt"></i>
          <h6>No purchases yet</h6>
          <p>Your exam card orders will show here</p>
        </div>`;
      return;
    }

    el.innerHTML = S.transactions
      .map((tx) => {
        const t = theme(tx.product);
        const st = statusClass(tx.status);
        const lbl = statusLabel(tx.status);
        const qty = tx.units || tx.quantity || 1;
        const ref = tx.transaction_ref || tx.request_id || tx.reference || '';
        return `
      <div class="ep-tx" data-tx="${esc(ref)}">
        <div class="ep-tx-icon"><i class="bi ${t.icon}"></i></div>
        <div class="ep-tx-body">
          <div class="ep-tx-name">${esc(tx.product || 'Exam Card')} × ${esc(qty)}</div>
          <div class="ep-tx-meta">
            <span><i class="bi bi-clock"></i> ${fdate(tx.created_at)}</span>
          </div>
        </div>
        <div class="ep-tx-right">
          <div class="ep-tx-amt">${money(tx.amount)}</div>
          <span class="tx-status ${st}">${esc(lbl)}</span>
        </div>
      </div>`;
      })
      .join('');
  }

  /* ─── 8. PURCHASE FLOW ────────────────────────────────────── */
  function selectProduct(pid) {
    const p = S.products.find((x) => String(x.card_type_id) === String(pid));
    if (!p) return toast('Error', 'Product not found. Refresh page.', 'error');
    if (!p.in_stock) return toast('Out of Stock', `${p.card_name} is unavailable`, 'error');

    S.product = p;
    S.qty = 1;
    syncShortcuts();
    updateConfirm();
    openOverlay('confirmModal');
  }

  function syncShortcuts() {
    document.querySelectorAll('.qty-shortcut').forEach((b) => {
      b.classList.toggle('active', parseInt(b.dataset.qty, 10) === S.qty);
    });
  }

  function updateConfirm() {
    if (!S.product) return;

    const unit = parseFloat(S.product.price) || 0;
    const total = unit * S.qty;
    const after = S.balance - total;
    const low = after < 0;

    setText('qtyDisplay', S.qty);
    setText('cCardName', S.product.card_name);
    setText('cUnitPrice', money(unit));
    setText('cQtyDisplay', S.qty);
    setText('cTotal', money(total));
    setText('cBalance', money(S.balance));
    setText('cBalanceAfter', low ? money(0) : money(after));

    const ba = $('cBalanceAfter');
    if (ba) ba.style.color = low ? '#dc2626' : '#16a34a';

    const errBox = $('confirmError');
    if (errBox) errBox.classList.toggle('show', low);
    setText(
      'confirmErrorText',
      low ? `Insufficient balance. You need ${money(total - S.balance)} more.` : '',
    );

    const go = $('proceedToPinBtn');
    if (go) go.disabled = low;

    const minus = $('qtyMinus');
    if (minus) minus.disabled = S.qty <= 1;
    const plus = $('qtyPlus');
    if (plus) plus.disabled = S.qty >= 100;
  }

  function dots(v) {
    for (let i = 0; i < 4; i++) {
      const d = $('dot' + i);
      if (d) d.classList.toggle('filled', i < v.length);
    }
  }

  function openPin() {
    if (!S.product) return toast('Error', 'Please select a product first', 'error');

    const total = (parseFloat(S.product.price) || 0) * S.qty;
    setText('pinSummaryText', `${S.qty} × ${S.product.card_name}`);
    setText('pinSummaryTotal', money(total));

    const inp = $('pinInput');
    if (inp) {
      inp.value = '';
      inp.type = 'password';
    }
    setHTML('pinEyeBtn', '<i class="bi bi-eye"></i>');
    $('pinError')?.classList.remove('show');
    const pay = $('confirmBuyBtn');
    if (pay) pay.disabled = true;
    dots('');

    closeOverlay('confirmModal');
    if (openOverlay('pinModal')) setTimeout(() => inp && inp.focus(), 320);
  }

  async function doPurchase() {
    if (S.busy) return; // ✅ block double submit
    const inp = $('pinInput');
    const pin = inp ? inp.value : '';
    if (pin.length !== 4 || !S.product) return;

    S.busy = true;
    const payBtn = $('confirmBuyBtn');
    if (payBtn) payBtn.disabled = true;

    closeOverlay('pinModal');
    openOverlay('processingOverlay');

    try {
      const intent = JSON.stringify([S.product.card_type_id, S.qty, S.product.price]);
      if (S.intent !== intent) {
        S.intent = intent;
        S.purchaseRef = crypto.randomUUID();
      }
      const r = await fetch('/exampins/purchase', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request_id: S.purchaseRef,
          quoted_price: Number(S.product.price),
          card_type_id: S.product.card_type_id,
          quantity: S.qty,
          pin: pin,
        }),
      });

      const d = await r.json();
      closeOverlay('processingOverlay');

      if (d.success) {
        S.intent = null;
        S.lastPurchase = d;

        /* ✅ refresh BEFORE showing success so status reads "Success" */
        await loadDashboard();
        await loadVault();

        showSuccess(d);
        toast('Success!', `${d.quantity} exam PIN(s) delivered`, 'success');
      } else {
        if (d.status === 'processing' || d.status === 'refunded') {
          if (d.status === 'refunded') S.intent = null;
          inp.value = '';
          toast(d.status === 'processing' ? 'Check your history' : 'Refunded', d.msg, 'info');
          await loadDashboard();
          await loadVault();
          return;
        }
        failBackToPin(d.msg || 'Transaction declined');
      }
    } catch (e) {
      console.error('[Purchase]', e);
      closeOverlay('processingOverlay');
      failBackToPin('Network error. Check your history before retrying.');
    } finally {
      S.busy = false;
    }
  }

  function failBackToPin(msg) {
    openOverlay('pinModal');
    $('pinError')?.classList.add('show');
    setText('pinErrorText', msg);
    const inp = $('pinInput');
    if (inp) inp.value = '';
    dots('');
    const pay = $('confirmBuyBtn');
    if (pay) pay.disabled = true;
  }

  function showSuccess(d) {
    setText('successMsg', d.msg || 'Your exam cards are ready');
    setText('successRef', d.reference || d.request_id || '—');
    setText('sCardName', d.card_name);
    setText('sQty', `${d.quantity} card(s)`);
    setText('sTotalPaid', money(d.total_charged));
    setText('sDate', fdate(d.transaction_date || new Date()));

    const cards = Array.isArray(d.cards) ? d.cards : [];
    setHTML(
      'pinsList',
      cards
        .map(
          (c, i) => `
      <div class="pin-card">
        <div class="pin-num">${i + 1}</div>
        <div class="pin-info">
          <div class="pin-serial">
            PIN ${i + 1} of ${cards.length} · Serial: ${esc(c.serial_no)}
          </div>
          <div class="pin-value">${esc(c.pin)}</div>
        </div>
        <button class="copy-pin-btn" type="button" data-cpin="${esc(c.pin)}">
          <i class="bi bi-copy"></i> Copy
        </button>
      </div>`,
        )
        .join(''),
    );

    openOverlay('successOverlay');
  }

  /* ─── 9. DETAIL VIEW ──────────────────────────────────────── */
  async function viewDetail(ref) {
    if (!ref) return;
    try {
      const r = await fetch(`/exampins/view/${encodeURIComponent(ref)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const d = await r.json();

      if (!d.success) return toast('Not found', d.msg || 'Transaction not found', 'error');

      const tx = d.transaction;
      const st = statusClass(tx.status);
      const lbl = statusLabel(tx.status);

      setText('dRef', tx.reference || tx.request_id);
      setText('dCard', tx.product);
      setText('dQty', `${tx.quantity || d.cards.length} card(s)`);
      setText('dAmount', money(tx.amount));
      setHTML('dStatus', `<span class="tx-status ${st}">${esc(lbl)}</span>`);
      setText('dDate', fdate(tx.created_at));

      const heroCls =
        st === 'success' ? 'green' : st === 'refunded' ? 'blue' : st === 'failed' ? 'red' : 'amber';

      const hero = $('detailHero');
      if (hero) hero.className = `sheet-hero ${heroCls}`;
      setText('detailHeroTitle', tx.product);
      setText('detailHeroSub', lbl.toUpperCase());

      const hi = $('detailHeroIcon');
      if (hi)
        hi.className =
          st === 'success'
            ? 'bi bi-check-circle-fill'
            : st === 'refunded'
              ? 'bi bi-arrow-counterclockwise'
              : st === 'failed'
                ? 'bi bi-x-circle-fill'
                : 'bi bi-hourglass-split';

      const sec = $('detailPinsSection');
      if (st === 'success' && d.cards.length) {
        if (sec) sec.style.display = 'block';
        setHTML(
          'detailPinsList',
          d.cards
            .map(
              (c, i) => `
          <div class="pin-card">
            <div class="pin-num">${i + 1}</div>
            <div class="pin-info">
              <div class="pin-serial">
                PIN ${i + 1} of ${d.cards.length} · Serial: ${esc(c.serial_no)}
              </div>
              <div class="pin-value">${esc(c.pin)}</div>
            </div>
            <button class="copy-pin-btn" type="button" data-cpin="${esc(c.pin)}">
              <i class="bi bi-copy"></i> Copy
            </button>
          </div>`,
            )
            .join(''),
        );
      } else if (sec) {
        sec.style.display = 'none';
      }

      openOverlay('detailOverlay');
    } catch (e) {
      console.error('[Detail]', e);
      toast('Error', 'Unable to load details', 'error');
    }
  }

  /* ─── 10. EXPORT ACTIONS ──────────────────────────────────── */
  function slipHTML(card, idx, total) {
    const t = theme(card.card_name);
    const n = idx != null && total ? ` ${idx + 1} of ${total}` : idx != null ? ` #${idx + 1}` : '';
    return `
      <div class="printable-slip">
        <h2 data-ui="s8356ec77">IA-CAFÉ</h2>
        <p data-ui="s8ff67979">
          Exam Scratch Card Voucher${n}
        </p>
        <hr data-ui="sc61b40a0" />
        <div data-ui="sc1f0c647">
          <div><strong>EXAM BODY:</strong> ${esc(t.label)}</div>
          <div><strong>CARD TYPE:</strong> ${esc(card.card_name)}</div>
          <div><strong>SERIAL NO:</strong> ${esc(card.serial_no)}</div>
          <div data-ui="s57481e55">
            <strong>PIN:</strong> ${esc(card.pin)}
          </div>
        </div>
        <hr data-ui="sc888eb5e" />
        <p data-ui="sa25f6abf">
          Issued: ${fdate(card.created_at || new Date())}
        </p>
        <p data-ui="sa11e53c8">
          Keep safe · iacafe.com.ng
        </p>
      </div>`;
  }

  function printSlips(html) {
    const area = $('printAreaContainer');
    if (!area) return;
    area.innerHTML = html;
    area.style.display = 'block';
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        area.style.display = 'none';
        area.innerHTML = '';
      }, 600);
    }, 120);
  }

  function downloadImage(card) {
    const el = $(`voucher-pin-${card.id}`);
    if (!el) return toast('Error', 'Voucher element not found', 'error');
    if (typeof html2canvas === 'undefined') {
      return toast('Unavailable', 'Image library not loaded', 'error');
    }

    toast('Generating...', 'Preparing your voucher image', 'info');

    html2canvas(el, { backgroundColor: '#111827', scale: 3, useCORS: true, logging: false })
      .then((canvas) => {
        const a = document.createElement('a');
        a.download = `${String(card.card_name).replace(/[^a-z0-9]/gi, '_')}_${card.serial_no}.png`;
        a.href = canvas.toDataURL('image/png');
        a.click();
        toast('Downloaded!', 'Voucher image saved', 'success');
      })
      .catch((err) => {
        console.error('[Image]', err);
        toast('Failed', 'Could not generate image', 'error');
      });
  }

  async function shareCard(card) {
    const t = theme(card.card_name);
    const text =
      `🎓 *${t.label} Exam Card*\n\n` +
      `*Card:* ${card.card_name}\n` +
      `*Serial:* ${card.serial_no}\n` +
      `*PIN:* ${card.pin}\n\n` +
      `_Purchased on IA-Café · iacafe.com.ng_`;

    if (navigator.share) {
      try {
        await navigator.share({ title: `${t.label} Card`, text });
      } catch {}
      return;
    }
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
  }

  /* ─── 11. EVENT BINDING ───────────────────────────────────── */
  function bind() {
    document.body.addEventListener('click', async (e) => {
      /* Buy button / product card */
      const buy = e.target.closest('[data-buy]');
      if (buy) {
        if (!buy.disabled) selectProduct(buy.dataset.buy);
        return;
      }

      const pcard = e.target.closest('[data-pid]');
      if (pcard && !pcard.classList.contains('out-of-stock')) {
        selectProduct(pcard.dataset.pid);
        return;
      }

      /* Quantity shortcuts */
      const sc = e.target.closest('.qty-shortcut');
      if (sc) {
        S.qty = parseInt(sc.dataset.qty, 10) || 1;
        syncShortcuts();
        updateConfirm();
        return;
      }

      /* Confirm modal */
      if (e.target.closest('#qtyPlus')) {
        if (S.qty < 100) {
          S.qty++;
          syncShortcuts();
          updateConfirm();
        }
        return;
      }
      if (e.target.closest('#qtyMinus')) {
        if (S.qty > 1) {
          S.qty--;
          syncShortcuts();
          updateConfirm();
        }
        return;
      }
      if (e.target.closest('#cancelConfirmBtn')) {
        closeOverlay('confirmModal');
        return;
      }
      if (e.target.closest('#proceedToPinBtn')) {
        openPin();
        return;
      }

      /* PIN modal */
      if (e.target.closest('#cancelPinBtn')) {
        closeOverlay('pinModal');
        openOverlay('confirmModal');
        return;
      }
      if (e.target.closest('#pinEyeBtn')) {
        const inp = $('pinInput');
        if (inp) {
          const hid = inp.type === 'password';
          inp.type = hid ? 'text' : 'password';
          setHTML('pinEyeBtn', `<i class="bi ${hid ? 'bi-eye-slash' : 'bi-eye'}"></i>`);
        }
        return;
      }
      if (e.target.closest('#confirmBuyBtn')) {
        doPurchase();
        return;
      }

      /* Success overlay */
      if (e.target.closest('#copyRefBtn')) {
        const ref = $('successRef')?.textContent || '';
        if (await copyText(ref)) toast('Copied!', 'Reference copied', 'info');
        return;
      }
      if (e.target.closest('#copyAllPinsBtn')) {
        if (!S.lastPurchase) return;
        const list = S.lastPurchase.cards || [];
        const txt = list
          .map(
            (c, i) =>
              `[${i + 1}/${list.length}] ${S.lastPurchase.card_name}\nSerial: ${c.serial_no}\nPIN: ${c.pin}`,
          )
          .join('\n\n');
        if (await copyText(txt)) {
          toast('Copied All!', `${list.length} PIN(s) copied`, 'success');
        }
        return;
      }
      if (e.target.closest('#printPinsBtn')) {
        if (!S.lastPurchase) return;
        const list = S.lastPurchase.cards || [];
        printSlips(
          list
            .map((c, i) =>
              slipHTML(
                {
                  ...c,
                  card_name: S.lastPurchase.card_name,
                  created_at: S.lastPurchase.transaction_date || new Date(),
                },
                i,
                list.length,
              ),
            )
            .join(''),
        );
        return;
      }
      if (e.target.closest('#doneSuccessBtn')) {
        closeOverlay('successOverlay');
        await loadDashboard();
        await loadVault();
        return;
      }

      /* Detail close */
      if (e.target.closest('#closeDetailBtn')) {
        closeOverlay('detailOverlay');
        return;
      }

      /* Toast close */
      if (e.target.closest('#toastCloseBtn')) {
        $('toastNotification')?.classList.remove('show');
        return;
      }

      /* Transaction history item */
      const txItem = e.target.closest('[data-tx]');
      if (txItem && txItem.dataset.tx) {
        viewDetail(txItem.dataset.tx);
        return;
      }

      /* Copy single PIN */
      const cp = e.target.closest('[data-cpin]');
      if (cp) {
        if (await copyText(cp.dataset.cpin)) {
          cp.innerHTML = '<i class="bi bi-check-lg"></i> Copied';
          cp.classList.add('copied');
          setTimeout(() => {
            cp.innerHTML = '<i class="bi bi-copy"></i> Copy';
            cp.classList.remove('copied');
          }, 1800);
        }
        return;
      }

      /* Per-PIN vault actions */
      const va = e.target.closest('[data-vact]');
      if (va) {
        const card = S.vault[va.dataset.vid];
        if (!card) return;
        const act = va.dataset.vact;

        if (act === 'copy') {
          if (await copyText(card.pin)) {
            const o = va.innerHTML;
            va.innerHTML = '<i class="bi bi-check-lg" data-ui="sf918b2a5"></i>';
            toast('Copied!', `PIN ${card.index} of ${card.total} copied`, 'success');
            setTimeout(() => {
              va.innerHTML = o;
            }, 1700);
          }
        } else if (act === 'print') {
          printSlips(slipHTML(card, card.index - 1, card.total));
        } else if (act === 'image') {
          downloadImage(card);
        } else if (act === 'share') {
          shareCard(card);
        }
        return;
      }

      /* Whole-order actions */
      const oa = e.target.closest('[data-oact]');
      if (oa) {
        const order = S.orders.find((o) => String(o.request_id) === String(oa.dataset.oid));
        if (!order) return;
        const act = oa.dataset.oact;

        if (act === 'copyall') {
          const txt = order.pins
            .map(
              (p, i) =>
                `[${i + 1}/${order.pins.length}] ${order.card_name}\nSerial: ${p.serial_no}\nPIN: ${p.pin}`,
            )
            .join('\n\n');
          if (await copyText(txt)) {
            toast('Copied!', `All ${order.pins.length} PIN(s) copied`, 'success');
          }
        } else if (act === 'printall') {
          printSlips(
            order.pins
              .map((p, i) =>
                slipHTML(
                  {
                    ...p,
                    card_name: order.card_name,
                    created_at: order.created_at,
                  },
                  i,
                  order.pins.length,
                ),
              )
              .join(''),
          );
        }
        return;
      }

      /* Backdrop click */
      if (e.target.classList.contains('ia-overlay') && e.target.id !== 'processingOverlay') {
        closeOverlay(e.target.id);
      }
    });

    /* PIN input */
    on($('pinInput'), 'input', (e) => {
      const v = e.target.value.replace(/\D/g, '').slice(0, 4);
      e.target.value = v;
      dots(v);
      const pay = $('confirmBuyBtn');
      if (pay) pay.disabled = v.length !== 4 || S.busy;
      if (v.length) $('pinError')?.classList.remove('show');
    });

    on($('pinInput'), 'keydown', (e) => {
      if (e.key === 'Enter' && e.target.value.length === 4) {
        e.preventDefault();
        doPurchase();
      }
    });

    /* Search */
    let st = null;
    on($('searchInput'), 'input', (e) => {
      clearTimeout(st);
      st = setTimeout(() => {
        const q = e.target.value.toLowerCase().trim();
        const out = q
          ? S.products.filter((p) => String(p.card_name).toLowerCase().includes(q))
          : S.products;
        renderProducts(out);
        setText('cardsStatus', q ? `${out.length} result(s)` : '');
      }, 160);
    });

    /* ESC closes overlays */
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      ['confirmModal', 'pinModal', 'successOverlay', 'detailOverlay'].forEach((id) => closeOverlay(id));
    });
  }

  /* ─── 12. INIT ────────────────────────────────────────────── */
  function greet() {
    const h = new Date().getHours();
    setText(
      'greetingText',
      h < 12 ? 'Good morning! ☀️' : h < 17 ? 'Good afternoon! 🌤️' : 'Good evening! 🌙',
    );
  }

  async function init() {
    greet();
    bind();
    await loadDashboard();
    await loadProducts();
    await loadVault();
    console.log('✅ Exam PINs v4.0.0 ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
