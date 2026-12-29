/**
 * dashboard.js — IA Café Lagoon dashboard
 * Render the signed-in wallet from boot data or a single request.
 */

document.addEventListener('DOMContentLoaded', () => {
  // ══════════════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════════════

  const BAL_KEY = 'ia_bal_hidden';

  function money(n) {
    return (
      '₦' +
      Number(n || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function relTime(dateStr) {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'Just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(diff / 3600000);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(diff / 86400000);
    if (d < 7) return `${d}d ago`;
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  }

  // ── Transaction type helpers ─────────────────────

  function getTxLabel(type) {
    const t = (type || '').toLowerCase();
    const community={giveaway_reserve:'Giveaway reservation',giveaway_return:'Unused prize returned',referral_withdrawal:'Referral reward',ticket_purchase:'Event tickets',ticket_earning:'Ticket sale'};if(Object.hasOwn(community,t))return community[t];
    if (t.includes('airtime_cash') || t.includes('airtime2cash') || t.includes('airtime-to-cash'))
      return 'Airtime to Cash';
    if (t.includes('airtime')) return 'Airtime';
    if (t.includes('data')) return 'Data Bundle';
    if (t.includes('electr')) return 'Electricity';
    if (t.includes('cable') || t.includes('tv')) return 'Cable TV';
    if (t.includes('betting') || t.includes('bet')) return 'Betting';
    if (t.includes('fund') || t.includes('deposit') || t.includes('topup')) return 'Wallet Funding';
    if (t.includes('withdraw')) return 'Withdrawal';
    if (t==='exampin') return 'Exam PINs';
    if (t.includes('epin') || t.includes('epins')) return 'ePIN';
    if (t.includes('smm') || t.includes('social')) return 'Social Boost';
    return type || 'Transaction';
  }

  function getTxIcon(type) {
    const t = (type || '').toLowerCase();
    if (t.includes('airtime_cash') || t.includes('airtime2cash')) return ['bi-arrow-left-right', 'ti-a2c'];
    if (t.includes('airtime')) return ['bi-phone', 'ti-airtime'];
    if (t.includes('data')) return ['bi-wifi', 'ti-data'];
    if (t.includes('electr')) return ['bi-lightning-charge', 'ti-electricity'];
    if (t.includes('cable') || t.includes('tv')) return ['bi-tv-fill', 'ti-tv'];
    if (t.includes('betting') || t.includes('bet')) return ['bi-controller', 'ti-betting'];
    if (t.includes('fund') || t.includes('deposit') || t.includes('topup'))
      return ['bi-arrow-down-left', 'ti-fund'];
    if (t.includes('withdraw')) return ['bi-arrow-down-circle-fill', 'ti-withdraw'];
    if (t.includes('epin')) return ['bi-ticket-perforated', 'ti-epin'];
    return ['bi-receipt', 'ti-default'];
  }

  function getTxStatusCls(status) {
    const s = (status || '').toLowerCase();
    if (/^(success|successful|completed|delivered)(-api)?$/.test(s))
      return ['tp-success', 'bi-check-circle-fill'];
    if (s.includes('pending') || s.includes('process')) return ['tp-pending', 'bi-clock-fill'];
    if (s.includes('refund')) return ['tp-refunded', 'bi-arrow-counterclockwise'];
    return ['tp-failed', 'bi-x-circle-fill'];
  }

  function isCredit(type) {
    const t = (type || '').toLowerCase();
    return (
      t.includes('fund') ||
      t.includes('deposit') ||
      t.includes('topup') ||
      t.includes('credit') ||
      t.includes('airtime_cash') ||
      t.includes('airtime2cash') ||
      t.includes('refund')
    );
  }

  // ══════════════════════════════════════════════════
  // BALANCE TOGGLE (eye button)
  // ══════════════════════════════════════════════════

  let balHidden = false;
  try {
    balHidden = localStorage.getItem(BAL_KEY) === '1';
  } catch {}
  let balValue = 0;

  const wAmount = document.getElementById('wAmount');
  const eyeIco = document.getElementById('eyeIco');
  const toggleBal = document.getElementById('toggleBal');
  const walletHeader = document.getElementById('walletHeader');

  function showBalance() {
    if (!wAmount) return;
    toggleBal.setAttribute('aria-label', balHidden ? 'Show balance' : 'Hide balance');
    if (balHidden) {
      wAmount.textContent = '₦ ••••••';

      if (eyeIco) eyeIco.className = 'bi bi-eye-slash';
    } else {
      wAmount.textContent = money(balValue);

      if (eyeIco) eyeIco.className = 'bi bi-eye';
    }
    // Keep header in sync
    if (walletHeader) {
      walletHeader.textContent = balHidden ? '₦•••' : money(balValue);
    }
  }

  if (toggleBal) {
    toggleBal.addEventListener('click', () => {
      balHidden = !balHidden;
      try {
        localStorage.setItem(BAL_KEY, balHidden ? '1' : '0');
      } catch {}
      showBalance();

      // Tiny bounce
      if (wAmount) {
        wAmount.style.transform = 'scale(0.95)';
        setTimeout(() => (wAmount.style.transform = ''), 150);
      }
    });
  }

  // ══════════════════════════════════════════════════
  // RENDER TRANSACTIONS
  // ══════════════════════════════════════════════════

  const txWrap = document.getElementById('txWrap');

  function escapeText(value) {
    const el = document.createElement('span');
    el.textContent = String(value);
    return el.innerHTML;
  }
  function renderTx(txs) {
    if (!txWrap) return;

    if (!txs || !txs.length) {
      txWrap.innerHTML = `
        <div class="tx-empty">
          <i class="bi bi-inbox"></i>
          <p>No transactions yet — start using IA Café!</p>
        </div>`;
      return;
    }

    txWrap.innerHTML = txs
      .map((tx, i) => {
        const label = getTxLabel(tx.type);
        const [ico, icoCls] = getTxIcon(tx.type);
        const [stCls, stIco] = getTxStatusCls(tx.status);
        const change = Number(tx.balance_after) - Number(tx.balance_before);
        const credit =
          tx.balance_before != null && tx.balance_after != null && Number.isFinite(change) && change !== 0
            ? change > 0
            : isCredit(tx.type);
        const sign = stCls==='tp-success'?(credit ? '+' : '−'):'';
        const amtCls = credit ? 'credit' : 'debit';
        const time = relTime(tx.created_at);
        const status = String(tx.status || 'unknown')
          .toLowerCase()
          .replace(/-api$/, '')
          .replaceAll('_', ' ');
        const detail =
          tx.product && String(tx.product).toLowerCase() !== label.toLowerCase()
            ? tx.product
            : tx.service_id || (tx.transaction_ref ? 'Ref · ' + String(tx.transaction_ref).slice(-10) : '');
        const amount = credit ? (tx.net_amount ?? tx.amount) : (tx.amount_charged ?? tx.amount);
        return `<a href="/transactions${tx.id ? '?id='+encodeURIComponent(tx.id) : ''}" class="entry"><span class="entry-icon ${icoCls}"><i class="bi ${ico}"></i></span>
      <span class="entry-name"><strong>${escapeText(label)}</strong><small>${escapeText(detail || time)}</small></span>
      <time>${escapeText(time)}</time><span class="state ${stCls}">${escapeText(status)}</span>
      <strong class="entry-amount ${amtCls}">${sign}${money(amount)}</strong></a>`;
      })
      .join('');
  }
  const byId = (id) => document.getElementById(id);
  byId('today').textContent = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Lagos',
  }).format(new Date());
  byId('expandServices').onclick = function () {
    const open = byId('grid').classList.toggle('expanded');
    this.setAttribute('aria-expanded', String(open));
    this.querySelector('span').textContent = open ? 'Show less' : 'View all';
  };
  const picker = byId('finder'),
    search = byId('query');
  const candidates = [...document.querySelectorAll('#grid a, .rail nav a')].filter(
    (a, i, l) => l.findIndex((x) => x.href === a.href) === i && !a.href.endsWith('/logout'),
  );
  function filter() {
    const results = candidates.filter((a) =>
      (a.textContent+' '+({'/bulk':'bulk airtime bulk data csv','/schedules':'schedule scheduled transactions scheduled airtime scheduled data recurring','/giveaways':'join giveaway host giveaway'}[a.pathname]||'')).toLowerCase().includes(search.value.trim().toLowerCase()),
    );
    byId('matches').replaceChildren(...results.map((a) => a.cloneNode(true)));
    if (!results.length) byId('matches').textContent = 'No matching services';
  }
  byId('find').onclick = () => {
    search.value = '';
    filter();
    picker.showModal();
    search.focus();
  };
  picker.querySelector('button').onclick = () => picker.close();
  search.oninput = filter;
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !picker.open && !['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
      e.preventDefault();
      byId('find').click();
    }
    if (e.key === 'Enter' && document.activeElement === search) byId('matches').querySelector('a')?.click();
  });
  // MAIN LOAD
  // ══════════════════════════════════════════════════

  async function initDashboard() {
    // Try boot data first (fastest — server renders it)
    const boot = window.__BOOT_DATA__;
    if (boot?.success) {
      applyData(boot);
      return;
    }

    // Fetch when boot data is not available.
    try {
      const r = await fetch('/api/dashboard', { credentials: 'include' });
      const data = await r.json();
      if (!r.ok || !data.success) throw Error('Wallet unavailable');
      applyData(data);
    } catch (err) {
      console.error('[Dashboard] Load failed:', err);
      if (wAmount) wAmount.textContent = '₦ --';
      txWrap.textContent = 'Could not load your wallet. Refresh to try again.';
    }
  }

  // ── Apply data to UI ─────────────────────────────

  function applyData(data) {
    const user = data.user || {};

    // Balance
    balValue = Number(user.balance || 0);
    if (balHidden) {
      showBalance();
    } else {
      showBalance();
      if (walletHeader) walletHeader.textContent = money(balValue);
    }

    // Greeting in wallet card
    const wSub = document.getElementById('wSub');
    if (byId('userNameHeader')) byId('userNameHeader').textContent = user.full_name || 'My profile';
    if (byId('userUIDDrawer')) byId('userUIDDrawer').textContent = user.uid || '';
    if (wSub) {
      const hour = new Date().getHours();
      const g = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
      const name = (user.full_name || '').split(' ')[0];
      wSub.textContent = `Good ${g}${name ? ', ' + name : ''}`;
      byId('avatar').textContent = (user.full_name || 'IA')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((x) => x[0])
        .join('')
        .toUpperCase();
    }

    // Transactions
    renderTx(data.transactions || []);

    // PIN modal
    if (!user.hasPin) {
      const m = document.getElementById('pinModal');
      if (m) m.style.display = 'flex';
    }
  }

  // Expose so app.js boot can call it
  window.renderDashboard = applyData;

  // ══════════════════════════════════════════════════
  // PIN SETUP
  // ══════════════════════════════════════════════════

  const setPinBtn = document.getElementById('setPinBtn');
  if (setPinBtn) {
    setPinBtn.addEventListener('click', async () => {
      const pin = document.getElementById('pinInput')?.value?.trim();
      const confirm = document.getElementById('confirmPinInput')?.value?.trim();
      const errEl = document.getElementById('pinError');

      if (!/^\d{4}$/.test(pin || '')) {
        if (errEl) errEl.textContent = 'PIN must be exactly 4 digits.';
        return;
      }
      if (pin !== confirm) {
        if (errEl) errEl.textContent = 'PINs do not match.';
        return;
      }

      try {
        const r = await fetch('/api/set-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ pin }),
        });
        if (r.ok) {
          document.getElementById('pinModal').style.display = 'none';
          const msg = document.getElementById('successMessage');
          if (msg) {
            msg.classList.remove('hidden');
            setTimeout(() => msg.classList.add('hidden'), 3000);
          }
        } else {
          if (errEl) errEl.textContent = 'Failed to set PIN. Try again.';
        }
      } catch {
        if (errEl) document.getElementById('pinError').textContent = 'Network error.';
      }
    });
  }

  // ══════════════════════════════════════════════════
  // BALANCE AUTO-REFRESH (every 60s)
  // ══════════════════════════════════════════════════

  async function refreshBalance() {
    try {
      const r = await fetch('/api/user/balance', { credentials: 'include' });
      const data = await r.json();
      if (data.success && typeof data.balance === 'number') {
        balValue = data.balance;
        showBalance();
      }
    } catch {}
  }

  setInterval(refreshBalance, 60000);

  // ══════════════════════════════════════════════════
  // FOOTER YEAR
  // ══════════════════════════════════════════════════

  const yr = document.getElementById('yearNow');
  if (yr) yr.textContent = new Date().getFullYear();

  // ══════════════════════════════════════════════════
  // INIT
  // ══════════════════════════════════════════════════

  initDashboard();
});
