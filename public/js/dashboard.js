
/**
 * dashboard.js — IA Café Dashboard V3
 * Works WITH app.js (no conflict, no double fetch)
 */

document.addEventListener('DOMContentLoaded', () => {

  // ══════════════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════════════

  const BAL_KEY = 'ia_bal_hidden';

  function money(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function relTime(dateStr) {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1)   return 'Just now';
    if (m < 60)  return `${m}m ago`;
    const h = Math.floor(diff / 3600000);
    if (h < 24)  return `${h}h ago`;
    const d = Math.floor(diff / 86400000);
    if (d < 7)   return `${d}d ago`;
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric'
    });
  }

  // ── Transaction type helpers ─────────────────────

  function getTxLabel(type) {
    const t = (type || '').toLowerCase();
    if (t.includes('airtime_cash') || t.includes('airtime2cash') || t.includes('airtime-to-cash')) return 'Airtime to Cash';
    if (t.includes('airtime'))     return 'Airtime';
    if (t.includes('data'))        return 'Data Bundle';
    if (t.includes('electr'))      return 'Electricity';
    if (t.includes('cable') || t.includes('tv')) return 'Cable TV';
    if (t.includes('betting') || t.includes('bet')) return 'Betting';
    if (t.includes('fund') || t.includes('deposit') || t.includes('topup')) return 'Wallet Funding';
    if (t.includes('withdraw'))    return 'Withdrawal';
    if (t.includes('epin') || t.includes('epins')) return 'ePIN';
    if (t.includes('smm') || t.includes('social')) return 'Social Boost';
    return type || 'Transaction';
  }

  function getTxIcon(type) {
    const t = (type || '').toLowerCase();
    if (t.includes('airtime_cash') || t.includes('airtime2cash')) return ['bi-arrow-left-right', 'ti-a2c'];
    if (t.includes('airtime'))     return ['bi-phone-fill',          'ti-airtime'];
    if (t.includes('data'))        return ['bi-wifi',                 'ti-data'];
    if (t.includes('electr'))      return ['bi-lightning-fill',       'ti-electricity'];
    if (t.includes('cable') || t.includes('tv')) return ['bi-tv-fill', 'ti-tv'];
    if (t.includes('betting') || t.includes('bet')) return ['bi-controller', 'ti-betting'];
    if (t.includes('fund') || t.includes('deposit') || t.includes('topup')) return ['bi-arrow-up-circle-fill', 'ti-fund'];
    if (t.includes('withdraw'))    return ['bi-arrow-down-circle-fill', 'ti-withdraw'];
    if (t.includes('epin'))        return ['bi-ticket-perforated',    'ti-epin'];
    return ['bi-receipt',                                              'ti-default'];
  }

  function getTxStatusCls(status) {
    const s = (status || '').toLowerCase();
    if (s.includes('success') || s.includes('complet') || s.includes('deliver')) return ['tp-success', 'bi-check-circle-fill'];
    if (s.includes('pending') || s.includes('process')) return ['tp-pending', 'bi-clock-fill'];
    if (s.includes('refund'))  return ['tp-refunded', 'bi-arrow-counterclockwise'];
    return ['tp-failed', 'bi-x-circle-fill'];
  }

  function isCredit(type) {
    const t = (type || '').toLowerCase();
    return t.includes('fund') || t.includes('deposit') ||
           t.includes('topup') || t.includes('credit') ||
           t.includes('airtime_cash') || t.includes('airtime2cash') ||
           t.includes('refund');
  }

  // ══════════════════════════════════════════════════
  // BALANCE TOGGLE (eye button)
  // ══════════════════════════════════════════════════

  let balHidden = localStorage.getItem(BAL_KEY) === '1';
  let balValue  = 0;

  const wAmount    = document.getElementById('wAmount');
  const eyeIco     = document.getElementById('eyeIco');
  const toggleBal  = document.getElementById('toggleBal');
  const walletHeader = document.getElementById('walletHeader');

  function showBalance() {
    if (!wAmount) return;
    if (balHidden) {
      wAmount.textContent = '₦ ••••••';
      wAmount.style.filter = '';
      if (eyeIco) eyeIco.className = 'bi bi-eye-slash-fill';
    } else {
      wAmount.textContent = money(balValue);
      wAmount.style.filter = '';
      if (eyeIco) eyeIco.className = 'bi bi-eye-fill';
    }
    // Keep header in sync
    if (walletHeader) {
      walletHeader.textContent = balHidden ? '₦•••' : money(balValue);
    }
  }

  if (toggleBal) {
    toggleBal.addEventListener('click', () => {
      balHidden = !balHidden;
      localStorage.setItem(BAL_KEY, balHidden ? '1' : '0');
      showBalance();

      // Tiny bounce
      if (wAmount) {
        wAmount.style.transform = 'scale(0.95)';
        setTimeout(() => (wAmount.style.transform = ''), 150);
      }
    });
  }

  // ══════════════════════════════════════════════════
  // COUNT-UP ANIMATION
  // ══════════════════════════════════════════════════

  function countUp(target, ms = 1000) {
    if (!wAmount || balHidden) { showBalance(); return; }
    const start = performance.now();
    function frame(now) {
      const p = Math.min((now - start) / ms, 1);
      // Ease out expo
      const e = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
      wAmount.textContent = money(target * e);
      if (p < 1) requestAnimationFrame(frame);
      else wAmount.textContent = money(target);
    }
    requestAnimationFrame(frame);
  }

  // ══════════════════════════════════════════════════
  // RENDER TRANSACTIONS
  // ══════════════════════════════════════════════════

  const txWrap = document.getElementById('txWrap');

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

    txWrap.innerHTML = txs.map((tx, i) => {
      const label             = getTxLabel(tx.type);
      const [ico, icoCls]     = getTxIcon(tx.type);
      const [stCls, stIco]    = getTxStatusCls(tx.status);
      const credit            = isCredit(tx.type);
      const sign              = credit ? '+' : '-';
      const amtCls            = credit ? 'credit' : 'debit';
      const time              = relTime(tx.created_at);
      const delay             = (i * 0.06).toFixed(2);

      return `
        <div class="tx-row"
             style="opacity:0;transform:translateY(16px);
                    transition:opacity 0.4s ease ${delay}s,
                               transform 0.4s ease ${delay}s;">
          <div class="tx-ico ${icoCls}">
            <i class="bi ${ico}"></i>
          </div>
          <div class="tx-mid">
            <div class="tx-name">${label}</div>
            <div class="tx-when">${time}</div>
          </div>
          <div class="tx-right">
            <div class="tx-amt ${amtCls}">${sign}${money(tx.amount)}</div>
            <div class="tx-pill ${stCls}">
              <i class="bi ${stIco}"></i> ${tx.status || 'unknown'}
            </div>
          </div>
        </div>`;
    }).join('');

    // Trigger slide-in after paint
    requestAnimationFrame(() => {
      txWrap.querySelectorAll('.tx-row').forEach(el => {
        el.style.opacity = '1';
        el.style.transform = 'translateY(0)';
      });
    });
  }

  // ══════════════════════════════════════════════════
  // MAIN LOAD — Uses app.js's single fetch
  // ══════════════════════════════════════════════════

  async function initDashboard() {
    // Wait for app.js to finish fetching
    // app.js sets window.App.loadHeader which calls /api/dashboard
    // We hook into that result via window.renderDashboard

    // Try boot data first (fastest — server renders it)
    const boot = window.__BOOT_DATA__;
    if (boot?.success) {
      applyData(boot);
      return;
    }

    // Otherwise fetch ourselves (only if app.js hasn't loaded yet)
    try {
      const r    = await fetch('/api/dashboard', { credentials: 'include' });
      const data = await r.json();
      if (data.success) applyData(data);
    } catch (err) {
      console.error('[Dashboard] Load failed:', err);
      if (wAmount) wAmount.textContent = '₦ --';
      renderTx([]);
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
      countUp(balValue);
      if (walletHeader) walletHeader.textContent = money(balValue);
    }

    // Greeting in wallet card
    const wSub = document.getElementById('wSub');
    if (wSub) {
      const hour = new Date().getHours();
      const g    = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
      const name = (user.full_name || '').split(' ')[0];
      wSub.innerHTML = `Good ${g}${name ? ', <span class="wh-name">' + name + '</span>' : ''}! 👋`;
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
      const pin     = document.getElementById('pinInput')?.value?.trim();
      const confirm = document.getElementById('confirmPinInput')?.value?.trim();
      const errEl   = document.getElementById('pinError');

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
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body:    JSON.stringify({ pin })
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
  // PROMO SLIDER
  // ══════════════════════════════════════════════════

  function initSlider() {
    const scroll = document.getElementById('promoScroll');
    const dots   = document.querySelectorAll('.p-dot');
    if (!scroll || !dots.length) return;

    const slides  = scroll.querySelectorAll('.promo-slide');
    let current   = 0;
    let timer;

    function goTo(idx) {
      current = (idx + slides.length) % slides.length;
      if (slides[current]) {
        slides[current].scrollIntoView({
          behavior: 'smooth', block: 'nearest', inline: 'start'
        });
      }
      dots.forEach((d, i) => d.classList.toggle('on', i === current));
    }

    function next() { goTo(current + 1); }

    function start() {
      stop();
      timer = setInterval(next, 3800);
    }

    function stop() { clearInterval(timer); }

    // Dot clicks
    dots.forEach(d => {
      d.addEventListener('click', () => {
        goTo(parseInt(d.dataset.i));
        start();
      });
    });

    // Scroll-based dot update
    scroll.addEventListener('scroll', () => {
      const w   = slides[0]?.offsetWidth || 1;
      const gap = 12;
      const idx = Math.round(scroll.scrollLeft / (w + gap));
      if (idx !== current) {
        current = idx;
        dots.forEach((d, i) => d.classList.toggle('on', i === current));
      }
    }, { passive: true });

    // Pause on interaction
    scroll.addEventListener('mouseenter', stop);
    scroll.addEventListener('mouseleave', start);
    scroll.addEventListener('touchstart', stop, { passive: true });
    scroll.addEventListener('touchend', () => setTimeout(start, 2500), { passive: true });

    start();
  }

  // ══════════════════════════════════════════════════
  // SLIDE-UP ANIMATIONS (IntersectionObserver)
  // ══════════════════════════════════════════════════

  function initAnimations() {
    const els = document.querySelectorAll('.slide-up');

    if (!('IntersectionObserver' in window)) {
      els.forEach(el => el.classList.add('in'));
      return;
    }

    const obs = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          obs.unobserve(e.target);
        }
      });
    }, { threshold: 0.08 });

    els.forEach(el => obs.observe(el));
  }

  // ══════════════════════════════════════════════════
  // BALANCE AUTO-REFRESH (every 60s)
  // ══════════════════════════════════════════════════

  async function refreshBalance() {
    try {
      const r    = await fetch('/api/user/balance', { credentials: 'include' });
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

  initAnimations();
  initSlider();
  initDashboard();

});
