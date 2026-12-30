
/**
 * transfer.js — IA Café Transfer V2
 * Internal + External + QR Scanner + My QR
 */

document.addEventListener('DOMContentLoaded', async () => {

  // ════════════════════════════════════════════════
  // INIT
  // ════════════════════════════════════════════════

  if (typeof Common !== 'undefined') {
    Common.greet?.();
    await Common.loadOffcanvas?.();
    await Common.loadDashboardPieces?.();
  }

  // ════════════════════════════════════════════════
  // CONFIG
  // ════════════════════════════════════════════════

  let CFG = {
    fee_percent:    null,
    min_amount:     50,
    max_amount:     100000,
    external_sites: []
  };

  async function loadConfig() {
    try {
      const r    = await fetch('/api/transfer/config');
      const data = await r.json();
      if (data.success && data.data) CFG = data.data;
    } catch {}

    // Update hint
    const hint = document.getElementById('amountHint');
    if (hint) {
      hint.innerHTML = `
        <i class="bi bi-info-circle"></i>
        Min ₦${CFG.min_amount.toLocaleString()} ·
        Max ₦${CFG.max_amount.toLocaleString()} ·
        ${CFG.fee_percent > 0
          ? `${CFG.fee_percent}% fee`
          : 'No fee'}`;
    }

    // Render external sites
    renderExtSites();
  }

  // ════════════════════════════════════════════════
  // HELPERS
  // ════════════════════════════════════════════════

  function safeText(value){return String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')}
  function money(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function relTime(d) {
    if (!d) return '';
    const diff = Date.now() - new Date(d).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1)  return 'Just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(diff / 3600000);
    if (h < 24) return `${h}h ago`;
    const days = Math.floor(diff / 86400000);
    if (days < 7) return `${days}d ago`;
    return new Date(d).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric'
    });
  }

  function calcFee(amount) {
    const fee   = Number((amount * CFG.fee_percent / 100).toFixed(2));
    const total = Number((amount + fee).toFixed(2));
    return { fee, total };
  }

  function initials(name) {
    return (name || '?').split(' ')
      .map(w => w[0]).join('').slice(0, 2).toUpperCase();
  }

  function setLoading(btn, on, text = 'Processing...') {
    if (!btn) return;
    if (on) {
      btn.dataset.orig = btn.innerHTML;
      btn.disabled     = true;
      btn.innerHTML    = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
    } else {
      btn.disabled  = false;
      btn.innerHTML = btn.dataset.orig || btn.innerHTML;
    }
  }

  function greeting() {
    const h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  }

  // Set greeting
  const greetEl = document.getElementById('greetingText');
  if (greetEl) greetEl.textContent = greeting() + '!';

  // ════════════════════════════════════════════════
  // TOAST
  // ════════════════════════════════════════════════

  let toastTimer;

  function showToast(type, title, msg) {
    const toast = document.getElementById('tfToast');
    const ico   = document.getElementById('toastIco');
    const tit   = document.getElementById('toastTitle');
    const m     = document.getElementById('toastMsg');
    if (!toast) return;
    clearTimeout(toastTimer);
    const icons = {
      success: 'bi-check-circle-fill',
      error:   'bi-exclamation-circle-fill',
      info:    'bi-info-circle-fill'
    };
    toast.className = `tf-toast ${type}`;
    if (ico) ico.className = `bi ${icons[type] || icons.info}`;
    if (tit) tit.textContent = title;
    if (m)   m.textContent   = msg;
    setTimeout(() => toast.classList.add('show'), 20);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 4500);
  }

  // ════════════════════════════════════════════════
  // WALLET BALANCE
  // ════════════════════════════════════════════════

  async function loadBalance() {
    try {
      const r    = await fetch('/api/user/balance', { credentials: 'include' });
      const data = await r.json();
      if (data.success) {
        const el = document.getElementById('heroBalance');
        if (el) el.textContent = money(data.balance);
        const wh = document.getElementById('walletHeader');
        if (wh) wh.textContent = money(data.balance);
      }
    } catch {}
  }

  // ════════════════════════════════════════════════
  // MAIN TAB SWITCHING
  // ════════════════════════════════════════════════

  const mainTabs   = document.querySelectorAll('.main-tab');
  const tabPanels  = document.querySelectorAll('.tab-panel');
  let   activeTab  = 'internal';

  mainTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      activeTab = target;

      mainTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      tabPanels.forEach(p => p.classList.remove('active'));
      const panel = document.getElementById(`tab-${target}`);
      if (panel) panel.classList.add('active');

      // Tab-specific init
      if (target === 'myqr')   loadMyQR();
      if (target === 'scanner') initScanner();
      if (target === 'external') {
        loadConnectedAccounts();
        goExtStep(1);
      }
    });
  });

  // ════════════════════════════════════════════════
  // ── INTERNAL TRANSFER ───────────────────────────
  // ════════════════════════════════════════════════

  // Step state
  let intStep        = 1;
  let recipientData  = null;
  let intTransfer    = null;

  // ── Step navigation ──────────────────────────────

  function goIntStep(n) {
    intStep = n;

    // Panels
    for (let i = 1; i <= 4; i++) {
      const p = document.getElementById(`iP${i}`);
      if (p) p.classList.toggle('active', i === n);
    }

    // Steps
    const stepIds  = ['iS1','iS2','iS3','iS4'];
    const lineIds  = ['iL1','iL2','iL3'];

    stepIds.forEach((id, idx) => {
      const el = document.getElementById(id);
      if (!el) return;
      const s = idx + 1;
      el.classList.remove('active','done');
      if (s < n)      el.classList.add('done');
      else if (s === n) el.classList.add('active');
    });

    lineIds.forEach((id, idx) => {
      const el = document.getElementById(id);
      if (!el) return;
      const s = idx + 1;
      el.classList.remove('active','done');
      if (s < n)      el.classList.add('done');
      else if (s === n) el.classList.add('active');
    });

    // Scroll to card top
    document.querySelector('.tf-card')?.scrollIntoView({
      behavior: 'smooth', block: 'nearest'
    });
  }

  // ── Saved recipients ──────────────────────────────

  async function loadSaved() {
    const scroll = document.getElementById('savedScroll');
    if (!scroll) return;

    try {
      const r    = await fetch('/api/transfer/saved', { credentials: 'include' });
      const data = await r.json();

      if (!data.success || !data.data?.length) {
        scroll.innerHTML = `
          <div data-ui="s6f1cb86d">
            No saved recipients yet
          </div>`;
        return;
      }

      scroll.innerHTML = data.data.map(s => `
        <div class="saved-item" data-uid="${safeText(s.recipient_uid)}"
             data-name="${safeText(s.full_name)}" data-id="${s.id}">
          <div class="sv-av">${safeText(initials(s.full_name))}</div>
          <div class="sv-name">${safeText((s.label || s.full_name).split(' ')[0])}</div>
          <button class="sv-del" data-id="${s.id}"
                  title="Remove">✕</button>
        </div>`).join('');

      // Click to select
      scroll.querySelectorAll('.saved-item').forEach(item => {
        item.addEventListener('click', e => {
          if (e.target.closest('.sv-del')) return;
          const uid  = item.dataset.uid;
          const name = item.dataset.name;
          selectRecipient({ uid, full_name: name });
        });
      });

      // Delete
      scroll.querySelectorAll('.sv-del').forEach(btn => {
        btn.addEventListener('click', async e => {
          e.stopPropagation();
          const id = btn.dataset.id;
          try {
            await fetch(`/api/transfer/saved/${id}`, {
              method: 'DELETE', credentials: 'include'
            });
            await loadSaved();
            showToast('info', 'Removed', 'Recipient removed from saved list');
          } catch {
            showToast('error', 'Error', 'Could not remove recipient');
          }
        });
      });

    } catch {
      scroll.innerHTML = `
        <div data-ui="sb5c8a04b">
          Could not load saved recipients
        </div>`;
    }
  }

  // ── Select recipient (shared between search & saved) ──

  function selectRecipient(data) {
    recipientData = data;

    // Update UI
    const rcAv   = document.getElementById('rcAv');
    const rcName = document.getElementById('rcName');
    const rcSub  = document.getElementById('rcSub');
    const rcCard = document.getElementById('recipientCard');
    const btn    = document.getElementById('iBtn1Next');

    if (rcAv)   rcAv.textContent   = initials(data.full_name);
    if (rcName) rcName.textContent = data.full_name;
    if (rcSub)  rcSub.textContent  = data.email || data.phone || data.uid;
    if (rcCard) rcCard.classList.add('show');
    if (btn)    btn.disabled        = false;

    // Fill recipient input
    const input = document.getElementById('recipientInput');
    if (input && data.uid) input.value = data.uid;

    showToast('success', 'Found!', `Recipient: ${data.full_name}`);
  }

  // ── Verify recipient ──────────────────────────────

  const recipientInput = document.getElementById('recipientInput');
  const verifyBtn      = document.getElementById('verifyBtn');
  const iBtn1Next      = document.getElementById('iBtn1Next');

  async function doVerify() {
    const q = recipientInput?.value?.trim();
    if (!q) {
      showToast('error', 'Required', 'Enter UID, email, or phone');
      return;
    }

    // Clear previous
    recipientData = null;
    document.getElementById('recipientCard')?.classList.remove('show');
    if (iBtn1Next) iBtn1Next.disabled = true;

    setLoading(verifyBtn, true);
    verifyBtn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';

    try {
      const r    = await fetch('/api/transfer/verify', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ recipient: q })
      });
      const data = await r.json();

      if (!data.success) {
        showToast('error', 'Not Found', data.msg || 'Recipient not found');
        return;
      }

      selectRecipient(data.data);

    } catch {
      showToast('error', 'Error', 'Network error. Try again.');
    } finally {
      verifyBtn.disabled  = false;
      verifyBtn.innerHTML = '<i class="bi bi-search"></i>';
    }
  }

  verifyBtn?.addEventListener('click', doVerify);
  recipientInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter') doVerify();
  });
  recipientInput?.addEventListener('input', () => {
    if (recipientData) {
      recipientData = null;
      document.getElementById('recipientCard')?.classList.remove('show');
      if (iBtn1Next) iBtn1Next.disabled = true;
    }
  });

  // Step 1 → 2
  iBtn1Next?.addEventListener('click', () => {
    if (!recipientData) return;

    // Fill step 2 recipient
    document.getElementById('p2Av').textContent   = initials(recipientData.full_name);
    document.getElementById('p2Name').textContent = recipientData.full_name;
    document.getElementById('sumName').textContent = recipientData.full_name;

    updateIntSummary();
    goIntStep(2);
    document.getElementById('amountInput')?.focus();
  });

  // ── Amount / Summary ──────────────────────────────

  const amountInput = document.getElementById('amountInput');
  const iBtn2Next   = document.getElementById('iBtn2Next');

  function updateIntSummary() {
    const amt = parseFloat(amountInput?.value) || 0;
    const { fee, total } = calcFee(amt);
    const valid = amt >= CFG.min_amount && amt <= CFG.max_amount;

    document.getElementById('sumAmt').textContent     = money(amt);
    document.getElementById('sumTotal').textContent   = money(total);
    document.getElementById('sumFeeLabel').textContent = `Fee (${CFG.fee_percent}%)`;

    const feeEl = document.getElementById('sumFee');
    if (feeEl) {
      feeEl.textContent = fee > 0 ? money(fee) : '₦0.00 (Free)';
      feeEl.className   = `tf-sum-val ${fee === 0 ? 'free-tag' : ''}`;
    }

    if (iBtn2Next) iBtn2Next.disabled = !valid;
    return { amt, fee, total, valid };
  }

  amountInput?.addEventListener('input', () => {
    document.querySelectorAll('#quickAmts .qa').forEach(b => b.classList.remove('on'));
    const v = parseFloat(amountInput.value);
    document.querySelectorAll('#quickAmts .qa').forEach(b => {
      if (parseFloat(b.dataset.a) === v) b.classList.add('on');
    });
    updateIntSummary();
  });

  document.getElementById('quickAmts')?.addEventListener('click', e => {
    const btn = e.target.closest('.qa');
    if (!btn) return;
    document.querySelectorAll('#quickAmts .qa').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    if (amountInput) amountInput.value = btn.dataset.a;
    updateIntSummary();
    amountInput?.focus();
  });

  // Step 2 → 3
  iBtn2Next?.addEventListener('click', () => {
    const { amt, fee, total, valid } = updateIntSummary();
    if (!valid) {
      showToast('error', 'Invalid Amount',
        `Enter between ₦${CFG.min_amount.toLocaleString()} and ₦${CFG.max_amount.toLocaleString()}`);
      return;
    }

    // Fill step 3
    document.getElementById('p3Name').textContent  = recipientData?.full_name || '—';
    document.getElementById('p3Amt').textContent   = money(amt);
    document.getElementById('p3Fee').textContent   = fee > 0 ? money(fee) : '₦0.00 (Free)';
    document.getElementById('p3Total').textContent = money(total);
    document.getElementById('sendText').textContent = `Send ${money(amt)}`;

    intTransfer = {request_id:crypto.randomUUID(),
      recipient_uid: recipientData.uid,
      amount: amt, fee, total,
      note: document.getElementById('noteInput')?.value?.trim() || ''
    };

    // Clear PIN
    clearPIN('pinRow');
    document.getElementById('pinErr').textContent = '';
    document.getElementById('iBtn3Send').disabled = true;

    goIntStep(3);
    setTimeout(() => {
      document.querySelector('.pin-d')?.focus();
    }, 400);
  });

  document.getElementById('iBtn2Back')?.addEventListener('click', () => goIntStep(1));

  // ── PIN handling ──────────────────────────────────

  function setupPIN(rowId, validateFn) {
    const digits = document.querySelectorAll(`#${rowId} .pin-d`);

    digits.forEach((inp, idx) => {
      inp.addEventListener('input', e => {
        const v = e.target.value.replace(/\D/g, '');
        e.target.value = v.slice(0, 1);
        e.target.classList.toggle('ok', !!v);
        if (v && idx < digits.length - 1) digits[idx + 1].focus();
        validateFn();
      });

      inp.addEventListener('keydown', e => {
        if (e.key === 'Backspace' && !inp.value && idx > 0) {
          digits[idx - 1].focus();
          digits[idx - 1].value = '';
          digits[idx - 1].classList.remove('ok');
        }
      });

      inp.addEventListener('paste', e => {
        e.preventDefault();
        const pasted = (e.clipboardData.getData('text') || '')
          .replace(/\D/g, '').slice(0, 4);
        pasted.split('').forEach((ch, i) => {
          if (digits[i]) {
            digits[i].value = ch;
            digits[i].classList.add('ok');
          }
        });
        const last = Math.min(pasted.length, digits.length - 1);
        digits[last]?.focus();
        validateFn();
      });
    });
  }

  function getPIN(rowId) {
    return Array.from(
      document.querySelectorAll(`#${rowId} .pin-d`)
    ).map(d => d.value).join('');
  }

  function clearPIN(rowId) {
    document.querySelectorAll(`#${rowId} .pin-d`).forEach(d => {
      d.value = '';
      d.classList.remove('ok');
    });
  }

  // Setup internal PIN
  setupPIN('pinRow', () => {
    const pin = getPIN('pinRow');
    const btn = document.getElementById('iBtn3Send');
    if (btn) btn.disabled = pin.length < 4;
    if (pin.length > 0) {
      document.getElementById('pinErr').textContent = '';
    }
  });

  // Step 3 → Send
  const iBtn3Send = document.getElementById('iBtn3Send');
  iBtn3Send?.addEventListener('click', async () => {
    const pin = getPIN('pinRow');
    if (pin.length < 4) {
      document.getElementById('pinErr').textContent = 'Enter your 4-digit PIN';
      return;
    }
    if (!intTransfer) return;

    setLoading(iBtn3Send, true, 'Sending...');
    document.getElementById('pinErr').textContent = '';

    try {
      const r = await Atlas.checkout('/api/transfer/send', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          request_id:intTransfer.request_id,quoted_percent: CFG.fee_percent,
          recipient_uid: intTransfer.recipient_uid,
          amount:        intTransfer.amount,
          pin,
          note:          intTransfer.note
        })
      });
      const data = await r.json();

      if(r.status===202||r.status>=500||IAState.open(data.status||data.data?.status)&&r.ok){Atlas.payment(r,data);return}
      if (!r.ok || data.success!==true || data.data?.status!=='success') {
        // Wrong PIN — clear & refocus
        clearPIN('pinRow');
        document.querySelectorAll('#pinRow .pin-d')[0]?.focus();
        document.getElementById('pinErr').textContent = data.msg || 'Failed';
        iBtn3Send.disabled = true;

        if (data.msg?.toLowerCase().includes('pin') ||
            data.msg?.toLowerCase().includes('incorrect')) {
          showToast('error', 'Wrong PIN', data.msg);
        } else {
          showToast('error', 'Failed', data.msg || 'Transfer failed');
        }
        return;
      }

      // ── SUCCESS ──────────────────────────────────
      const d = data.data;
      document.getElementById('rName').textContent  = d.recipient_name;
      document.getElementById('rAmt').textContent   = money(d.amount);
      document.getElementById('rFee').textContent   = d.fee > 0 ? money(d.fee) : '₦0.00 (Free)';
      document.getElementById('rTotal').textContent = money(d.total_deducted);
      document.getElementById('rBal').textContent   = money(d.balance_after);
      document.getElementById('rRef').textContent   = d.reference;
      document.getElementById('successSub').textContent =
        `${money(d.amount)} sent to ${d.recipient_name} successfully!`;

      // Auto-save recipient
      try {
        await fetch('/api/transfer/saved', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            quoted_percent: CFG.fee_percent,
          recipient_uid: intTransfer.recipient_uid,
            label: recipientData?.full_name
          })
        });
      } catch {}

      goIntStep(4);
      showToast('success', 'Sent!', `${money(d.amount)} sent to ${d.recipient_name}`);
      await loadBalance();
      await loadRecent();
      await loadSaved();
      if (window.App?.loadHeader) window.App.loadHeader();

    } catch {
      showToast('error', 'Network Error', 'Check transaction history before retrying.');
      document.getElementById('pinErr').textContent = 'Network error. Try again.';
    } finally {
      setLoading(iBtn3Send, false);
    }
  });

  document.getElementById('iBtn3Back')?.addEventListener('click', () => {
    clearPIN('pinRow');
    document.getElementById('pinErr').textContent = '';
    goIntStep(2);
  });

  // Reset internal transfer
  document.getElementById('btnNewTransfer')?.addEventListener('click', () => {
    recipientData = null;
    intTransfer   = null;
    if (recipientInput) recipientInput.value = '';
    if (amountInput)    amountInput.value    = '';
    const noteInput = document.getElementById('noteInput');
    if (noteInput) noteInput.value = '';
    document.getElementById('recipientCard')?.classList.remove('show');
    document.querySelectorAll('#quickAmts .qa').forEach(b => b.classList.remove('on'));
    if (iBtn1Next) iBtn1Next.disabled = true;
    updateIntSummary();
    goIntStep(1);
    recipientInput?.focus();
  });

  // ════════════════════════════════════════════════
  // ── EXTERNAL TRANSFER ────────────────────────────
  // ════════════════════════════════════════════════

  let extStep        = 1;
  let selectedSite   = null;
  let selectedConnId = null;
  let extTransfer    = null;

  function goExtStep(n) {
    extStep = n;

    for (let i = 1; i <= 4; i++) {
      const p = document.getElementById(`eP${i}`);
      if (p) p.classList.toggle('active', i === n);
    }

    ['eS1','eS2','eS3','eS4'].forEach((id, idx) => {
      const el = document.getElementById(id);
      if (!el) return;
      const s = idx + 1;
      el.classList.remove('active','done');
      if (s < n)      el.classList.add('done');
      else if (s === n) el.classList.add('active');
    });

    ['eL1','eL2','eL3'].forEach((id, idx) => {
      const el = document.getElementById(id);
      if (!el) return;
      const s = idx + 1;
      el.classList.remove('active','done');
      if (s < n)      el.classList.add('done');
      else if (s === n) el.classList.add('active');
    });
  }

  // ── Render external sites ─────────────────────────

  function renderExtSites() {
    const container = document.getElementById('extSitesList');
    if (!container) return;

    if (!CFG.external_sites?.length) {
      container.innerHTML = `
        <div data-ui="s3936d22c">
          <i class="bi bi-globe2" data-ui="sf03ccf0c"></i>
          <p data-ui="s5e0300a5">No external platforms configured yet</p>
        </div>`;
      return;
    }

    container.innerHTML = CFG.external_sites.map(site => `
      <div class="ext-site-card" data-key="${site.key}">
        <div class="ext-site-ico">
          <i class="bi ${site.icon}"></i>
        </div>
        <div class="ext-site-info">
          <div class="ext-site-name">${site.name}</div>
          <div class="ext-site-url">iacafe platform</div>
        </div>
        <span class="ext-site-badge ${site.enabled ? 'ext-badge-live' : 'ext-badge-soon'}">
          ${site.enabled ? 'Live' : 'Soon'}
        </span>
      </div>`).join('');

    container.querySelectorAll('.ext-site-card').forEach(card => {
      card.addEventListener('click', () => {
        const key  = card.dataset.key;
        const site = CFG.external_sites.find(s => s.key === key);
        if (!site) return;

        if (!site.enabled) {
          showToast('info', 'Coming Soon',
            `${site.name} transfers will be available soon!`);
          return;
        }

        container.querySelectorAll('.ext-site-card')
          .forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');

        selectedSite = site;
        document.getElementById('eBtn1Next').disabled = false;
      });
    });
  }

  document.getElementById('eBtn1Next')?.addEventListener('click', () => {
    if (!selectedSite) return;
    document.getElementById('selectedSiteName').textContent = selectedSite.name;

    // Load connected accounts for this site
    loadConnectedAccounts();

    // Update external summary
    document.getElementById('extSumSite').textContent = selectedSite.name;

    goExtStep(2);
    document.getElementById('extAccountInput')?.focus();
  });

  // ── Connected accounts ────────────────────────────

  async function loadConnectedAccounts() {
    const list = document.getElementById('connList');
    if (!list) return;

    try {
      const r    = await fetch('/api/transfer/connected', { credentials: 'include' });
      const data = await r.json();

      const filtered = (data.data || []).filter(
        a => !selectedSite || a.site_key === selectedSite?.key
      );

      if (!filtered.length) {
        list.innerHTML = `
          <div data-ui="s52111178">
            No saved accounts for this platform yet
          </div>`;
        return;
      }

      list.innerHTML = filtered.map(a => `
        <div class="conn-item" data-id="${a.account_id}" data-conn-id="${a.id}">
          <div class="conn-av si-green">
            <i class="bi bi-person-fill" data-ui="sf918b2a5"></i>
          </div>
          <div class="conn-info">
            <div class="conn-id">${a.account_id}</div>
            <div class="conn-lbl">${a.label || a.site_name}</div>
          </div>
          <button class="conn-del" data-conn-id="${a.id}" title="Remove">
            <i class="bi bi-trash3"></i>
          </button>
        </div>`).join('');

      // Click to select
      list.querySelectorAll('.conn-item').forEach(item => {
        item.addEventListener('click', e => {
          if (e.target.closest('.conn-del')) return;
          list.querySelectorAll('.conn-item')
            .forEach(i => i.classList.remove('selected'));
          item.classList.add('selected');
          const accId = item.dataset.id;
          const extInput = document.getElementById('extAccountInput');
          if (extInput) extInput.value = accId;
          selectedConnId = accId;
          validateExtAccount();
        });
      });

      // Delete connected
      list.querySelectorAll('.conn-del').forEach(btn => {
        btn.addEventListener('click', async e => {
          e.stopPropagation();
          const id = btn.dataset.connId;
          try {
            await fetch(`/api/transfer/connected/${id}`, {
              method: 'DELETE', credentials: 'include'
            });
            await loadConnectedAccounts();
            showToast('info', 'Removed', 'Account removed');
          } catch {
            showToast('error', 'Error', 'Could not remove account');
          }
        });
      });

    } catch {
      list.innerHTML = `
        <div data-ui="s69d4101b">
          Could not load saved accounts
        </div>`;
    }
  }

  const extAccountInput = document.getElementById('extAccountInput');
  extAccountInput?.addEventListener('input', validateExtAccount);

  function validateExtAccount() {
    const val = extAccountInput?.value?.trim();
    const btn = document.getElementById('eBtn2Next');
    if (btn) btn.disabled = !val || val.length < 2;
  }

  document.getElementById('eBtn2Next')?.addEventListener('click', () => {
    const accId = extAccountInput?.value?.trim();
    if (!accId) {
      showToast('error', 'Required', 'Enter account ID');
      return;
    }

    // Update step 3 recap
    document.getElementById('extRecapName').textContent = selectedSite?.name || '—';
    document.getElementById('extRecapSub').textContent  = `Account: ${accId}`;
    document.getElementById('extSumAccount').textContent = accId;

    extTransfer = {request_id:crypto.randomUUID(), site_key: selectedSite.key, account_id: accId };

    // Clear ext PIN
    clearPIN('extPinRow');
    document.getElementById('extPinErr').textContent = '';
    document.getElementById('eBtn3Send').disabled    = true;
    updateExtSummary();

    goExtStep(3);
    document.getElementById('extAmountInput')?.focus();
  });

  document.getElementById('eBtn2Back')?.addEventListener('click', () => goExtStep(1));

  // ── External amount ───────────────────────────────

  const extAmountInput = document.getElementById('extAmountInput');

  function updateExtSummary() {
    const amt = parseFloat(extAmountInput?.value) || 0;
    const { fee, total } = calcFee(amt);
    const valid = amt >= CFG.min_amount && amt <= CFG.max_amount;

    document.getElementById('extSumAmt').textContent   = money(amt);
    document.getElementById('extSumTotal').textContent = money(total);

    const feeEl = document.getElementById('extSumFee');
    if (feeEl) {
      feeEl.textContent = fee > 0 ? money(fee) : '₦0.00 (Free)';
      feeEl.className   = `tf-sum-val ${fee === 0 ? 'free-tag' : ''}`;
    }

    document.getElementById('extSendText').textContent = `Send ${money(amt)}`;

    const pinFull = getPIN('extPinRow').length >= 4;
    const btn = document.getElementById('eBtn3Send');
    if (btn) btn.disabled = !(valid && pinFull);

    return { amt, fee, total, valid };
  }

  extAmountInput?.addEventListener('input', () => {
    document.querySelectorAll('#extQuickAmts .qa').forEach(b => b.classList.remove('on'));
    const v = parseFloat(extAmountInput.value);
    document.querySelectorAll('#extQuickAmts .qa').forEach(b => {
      if (parseFloat(b.dataset.a) === v) b.classList.add('on');
    });
    updateExtSummary();
  });

  document.getElementById('extQuickAmts')?.addEventListener('click', e => {
    const btn = e.target.closest('.qa');
    if (!btn) return;
    document.querySelectorAll('#extQuickAmts .qa').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    if (extAmountInput) extAmountInput.value = btn.dataset.a;
    updateExtSummary();
    extAmountInput?.focus();
  });

  // Setup external PIN
  setupPIN('extPinRow', () => {
    const pin = getPIN('extPinRow');
    document.getElementById('extPinErr').textContent = '';
    updateExtSummary();
  });

  // ── External send ─────────────────────────────────

  const eBtn3Send = document.getElementById('eBtn3Send');
  eBtn3Send?.addEventListener('click', async () => {
    const pin = getPIN('extPinRow');
    if (pin.length < 4) {
      document.getElementById('extPinErr').textContent = 'Enter your 4-digit PIN';
      return;
    }

    const { amt, fee, total, valid } = updateExtSummary();
    if (!valid) {
      showToast('error', 'Invalid Amount', 'Check amount limits');
      return;
    }

    // Save account if checkbox checked
    const saveCheck = document.getElementById('saveAccountCheck');
    if (saveCheck?.checked && extTransfer && selectedSite) {
      try {
        await fetch('/api/transfer/connected', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            quoted_percent: CFG.fee_percent,
          site_key:   extTransfer.site_key,
            account_id: extTransfer.account_id
          })
        });
      } catch {}
    }

    setLoading(eBtn3Send, true, 'Sending...');
    document.getElementById('extPinErr').textContent = '';

    try {
      const r = await Atlas.checkout('/api/transfer/send-external', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          request_id:extTransfer.request_id,quoted_percent: CFG.fee_percent,
          site_key:   extTransfer.site_key,
          account_id: extTransfer.account_id,
          amount:     amt,
          pin
        })
      });
      const data = await r.json();

      if(r.status===202||r.status>=500||IAState.open(data.status||data.data?.status)&&r.ok){Atlas.payment(r,data);return}
      if (!r.ok || data.success!==true || data.data?.status!=='success') {
        clearPIN('extPinRow');
        document.querySelectorAll('#extPinRow .pin-d')[0]?.focus();
        eBtn3Send.disabled = true;
        document.getElementById('extPinErr').textContent = data.msg || 'Failed';
        showToast('error', 'Failed', data.msg || 'Transfer failed');
        return;
      }

      // SUCCESS
      const d = data.data;
      document.getElementById('erSite').textContent    = d.site_name;
      document.getElementById('erAccount').textContent = d.account_id;
      document.getElementById('erAmt').textContent     = money(d.amount);
      document.getElementById('erFee').textContent     = d.fee > 0 ? money(d.fee) : '₦0.00 (Free)';
      document.getElementById('erTotal').textContent   = money(d.total_deducted);
      document.getElementById('erBal').textContent     = money(d.balance_after);
      document.getElementById('erRef').textContent     = d.reference;
      document.getElementById('extSuccessSub').textContent =
        `${money(d.amount)} sent to ${d.site_name}!`;

      goExtStep(4);
      showToast('success', 'Sent!', `${money(d.amount)} sent to ${d.site_name}`);
      await loadBalance();
      await loadRecent();
      if (window.App?.loadHeader) window.App.loadHeader();

    } catch {
      showToast('error', 'Network Error', 'Check transaction history before retrying.');
      document.getElementById('extPinErr').textContent = 'Network error.';
    } finally {
      setLoading(eBtn3Send, false);
    }
  });

  document.getElementById('eBtn3Back')?.addEventListener('click', () => {
    clearPIN('extPinRow');
    document.getElementById('extPinErr').textContent = '';
    goExtStep(2);
  });

  document.getElementById('btnNewExtTransfer')?.addEventListener('click', () => {
    selectedSite   = null;
    selectedConnId = null;
    extTransfer    = null;
    if (extAccountInput) extAccountInput.value = '';
    if (extAmountInput)  extAmountInput.value  = '';
    if (document.getElementById('saveAccountCheck')) {
      document.getElementById('saveAccountCheck').checked = false;
    }
    document.querySelectorAll('#extSitesList .ext-site-card')
      .forEach(c => c.classList.remove('selected'));
    document.getElementById('eBtn1Next').disabled = true;
    document.querySelectorAll('#extQuickAmts .qa').forEach(b => b.classList.remove('on'));
    goExtStep(1);
  });

  // ════════════════════════════════════════════════
  // ── QR SCANNER ───────────────────────────────────
  // ════════════════════════════════════════════════

  let scanStream   = null;
  let scanInterval = null;
  let scanCanvas   = document.createElement('canvas');
  let scanCtx      = scanCanvas.getContext('2d');
  let scannedData  = null;

  const scannerVideo  = document.getElementById('scannerVideo');
  const startScanBtn  = document.getElementById('startScanBtn');
  const stopScanBtn   = document.getElementById('stopScanBtn');
  const sendToScanned = document.getElementById('sendToScanned');
  const scanResult    = document.getElementById('scanResult');

  function initScanner() {
    // Only start if on scanner tab
    if (activeTab !== 'scanner') return;
  }

  startScanBtn?.addEventListener('click', async () => {
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width:  { ideal: 640 },
          height: { ideal: 640 }
        }
      });
      scannerVideo.srcObject = scanStream;
      await scannerVideo.play();

      startScanBtn.style.display = 'none';
      stopScanBtn.style.display  = 'flex';

      // Start scanning frames
      scanInterval = setInterval(scanFrame, 200);

    } catch (err) {
      console.error('[Scanner] Camera error:', err);
      showToast('error', 'Camera Error',
        'Could not access camera. Check permissions.');
    }
  });

  stopScanBtn?.addEventListener('click', stopScanner);

  function stopScanner() {
    if (scanStream) {
      scanStream.getTracks().forEach(t => t.stop());
      scanStream = null;
    }
    clearInterval(scanInterval);
    if (scannerVideo) scannerVideo.srcObject = null;
    startScanBtn.style.display = 'flex';
    stopScanBtn.style.display  = 'none';
  }

  function scanFrame() {
    if (!scannerVideo || scannerVideo.readyState !== scannerVideo.HAVE_ENOUGH_DATA) return;

    const w = scannerVideo.videoWidth;
    const h = scannerVideo.videoHeight;
    if (!w || !h) return;

    scanCanvas.width  = w;
    scanCanvas.height = h;
    scanCtx.drawImage(scannerVideo, 0, 0, w, h);

    const imageData = scanCtx.getImageData(0, 0, w, h);

    // Use jsQR library
    if (typeof jsQR === 'undefined') return;

    const code = jsQR(imageData.data, w, h, {
      inversionAttempts: 'dontInvert'
    });

    if (code && code.data) {
      handleQRResult(code.data);
    }
  }

  function handleQRResult(raw) {
    try {
      const data = JSON.parse(raw);

      if (data.type !== 'iacafe_transfer') {
        showToast('error', 'Invalid QR', 'This QR code is not from IA Café');
        return;
      }

      if (scannedData?.uid === data.uid) return; // Already scanned same code

      scannedData = data;

      // Show result
      document.getElementById('scanName').textContent = data.name || data.uid;
      document.getElementById('scanSub').textContent  = `UID: ${data.uid}`;
      scanResult.classList.add('show');

      sendToScanned.style.display = 'flex';

      // Vibrate
      if (navigator.vibrate) navigator.vibrate([100, 50, 100]);

      showToast('success', 'QR Scanned!', `Found: ${data.name}`);

      // Stop scanner
      stopScanner();

    } catch {
      // Not a valid JSON QR — ignore
    }
  }

  sendToScanned?.addEventListener('click', () => {
    if (!scannedData) return;

    // Switch to internal tab and pre-fill
    const intTab = document.querySelector('[data-tab="internal"]');
    intTab?.click();

    setTimeout(() => {
      recipientData = null;
      document.getElementById('recipientCard')?.classList.remove('show');
      if (iBtn1Next) iBtn1Next.disabled = true;

      // Set input and auto-verify
      if (recipientInput) recipientInput.value = scannedData.uid;
      selectRecipient({
        uid:       scannedData.uid,
        full_name: scannedData.name || 'IA Café User'
      });

      // Reset scanner state
      scannedData = null;
      scanResult?.classList.remove('show');
      if (sendToScanned) sendToScanned.style.display = 'none';
    }, 300);
  });

  // Stop scanner when leaving tab
  mainTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      if (tab.dataset.tab !== 'scanner' && scanStream) {
        stopScanner();
      }
    });
  });

  // ════════════════════════════════════════════════
  // ── MY QR CODE ────────────────────────────────────
  // ════════════════════════════════════════════════

  let qrLoaded = false;

  async function loadMyQR() {
    if (qrLoaded) return;

    const box  = document.getElementById('qrImgBox');
    const name = document.getElementById('qrName');
    const uid  = document.getElementById('qrUID');
    if (!box) return;

    try {
      const r    = await fetch('/api/transfer/qr', { credentials: 'include' });
      const data = await r.json();

      if (!data.success) {
        box.innerHTML = `
          <div data-ui="s4b34f532">
            <i class="bi bi-exclamation-circle" data-ui="sba1aab40"></i>
            <p data-ui="s23d3f3aa">Failed to load QR</p>
          </div>`;
        return;
      }

      box.innerHTML = `<img src="${data.data.qr_image}"
        alt="Your IA Café Transfer QR Code"
        id="qrImgEl" />`;

      if (name) name.textContent = data.data.full_name;
      if (uid)  uid.textContent  = `UID: ${data.data.uid}`;

      qrLoaded = true;

    } catch {
      box.innerHTML = `
        <div data-ui="sec62245f">
          <i class="bi bi-wifi-off" data-ui="sba1aab40"></i>
          <p data-ui="s23d3f3aa">Network error</p>
        </div>`;
    }
  }

  // Download QR
  document.getElementById('downloadQR')?.addEventListener('click', () => {
    const img = document.getElementById('qrImgEl');
    if (!img) return;
    const a = document.createElement('a');
    a.href     = img.src;
    a.download = 'iacafe-transfer-qr.png';
    a.click();
    showToast('success', 'Downloaded!', 'QR code saved to your device');
  });

  // Share QR
  document.getElementById('shareQR')?.addEventListener('click', async () => {
    const img = document.getElementById('qrImgEl');
    if (!img) return;

    if (navigator.share) {
      try {
        // Convert to blob
        const resp  = await fetch(img.src);
        const blob  = await resp.blob();
        const file  = new File([blob], 'iacafe-qr.png', { type: 'image/png' });
        await navigator.share({
          title: 'My IA Café Transfer QR',
          text:  'Scan this QR code to send me money on IA Café!',
          files: [file]
        });
      } catch {}
    } else {
      // Copy image URL fallback
      try {
        await navigator.clipboard.writeText(
          `Send me money on IA Café — UID: ${document.getElementById('qrUID')?.textContent}`
        );
        showToast('success', 'Copied!', 'Share info copied to clipboard');
      } catch {
        showToast('info', 'Share', 'Long-press the QR image to save it');
      }
    }
  });

  // ════════════════════════════════════════════════
  // RECENT TRANSFERS
  // ════════════════════════════════════════════════

  async function loadRecent() {
    const wrap = document.getElementById('recentWrap');
    if (!wrap) return;

    try {
      const r    = await fetch('/api/transfer/recent?limit=10', { credentials: 'include' });
      const data = await r.json();

      if (!data.success || !data.data?.length) {
        wrap.innerHTML = `
          <div data-ui="sb258a5e1">
            <i class="bi bi-inbox" data-ui="sbaeb0ffe"></i>
            <p data-ui="s5e0300a5">No transfers yet</p>
          </div>`;
        return;
      }

      wrap.innerHTML = data.data.map((tx, i) => {
        const isOut = tx.type === 'transfer_out';
        const isExt = tx.type === 'transfer_external';
        const isIn  = tx.type === 'transfer_in';

        const icoCls = isOut ? 'trf-out' : isIn ? 'trf-in' : 'trf-ext';
        const ico    = isOut ? 'bi-arrow-up-right'
                     : isIn  ? 'bi-arrow-down-left'
                     : 'bi-globe2';
        const amtCls = (isOut || isExt) ? 'out' : 'in';
        const sign   = (isOut || isExt) ? '-' : '+';
        const label  = (tx.product || '')
          .replace('Transfer to ', '')
          .replace('Transfer from ', '');

        return `
          <div class="trf-row">
            <div class="trf-ico ${icoCls}">
              <i class="bi ${ico}"></i>
            </div>
            <div class="trf-info">
              <div class="trf-name">
                ${isOut ? 'To' : isExt ? 'External' : 'From'}: ${safeText(label || '—')}
              </div>
              <div class="trf-time">${relTime(tx.created_at)}</div>
            </div>
            <div class="trf-right">
              <div class="trf-amt ${amtCls}">${sign}${money(tx.amount)}</div>
              <div class="trf-status">${safeText(tx.status||'')}</div>
            </div>
          </div>`;
      }).join('');

      // Animate in
      requestAnimationFrame(() => {
        wrap.querySelectorAll('.trf-row').forEach(el => {
          el.style.opacity   = '1';
          el.style.transform = 'translateY(0)';
        });
      });

    } catch {
      wrap.innerHTML = `
        <div data-ui="s79243b0c">
          <p data-ui="s5e0300a5">Could not load transfers</p>
        </div>`;
    }
  }

  // ════════════════════════════════════════════════
  // INIT
  // ════════════════════════════════════════════════

  await loadConfig();
  if(CFG.fee_percent==null){document.getElementById('amountHint').textContent='Rates unavailable. Please reload.';document.querySelectorAll('input').forEach(el=>el.disabled=true);return;}
  loadBalance();
  loadSaved();
  loadRecent();
  goIntStep(1);

  console.log('[Transfer] Ready ✅');
});
