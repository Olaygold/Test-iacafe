
/* ═══════════════════════════════════════════════════════════════════════
   /js/withdraw.js - SS FASHION (Updated)
   ─ Keeps your exact working backend API calls
   ─ Updated for new HTML element IDs + new UI
   ═══════════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {

  /* ─────────────────────────────────────────────
     COMMON INIT
     ───────────────────────────────────────────── */
  if (typeof Common !== 'undefined') {
    Common.greet?.();
    await Common.loadOffcanvas?.();
    await Common.loadDashboardPieces?.();
  }

  const $ = (s, r = document) => r.querySelector(s);

  /* ─────────────────────────────────────────────
     ELEMENTS
     ───────────────────────────────────────────── */

  // Main form
  const verifiedAccounts  = $('#verifiedAccounts');
  const amountInput       = $('#amount');
  const pinInput          = $('#pin');
  const pinToggle         = $('#pinToggle');
  const withdrawBtn       = $('#withdrawBtn');
  const withdrawBtnText   = $('#withdrawBtnText');
  const refreshBtn        = $('#refreshBtn');
  const recentList        = $('#recentList');
  const feeInfo           = $('#feeInfo');
  const feeTotal          = $('#feeTotal');
  const withdrawError     = $('#withdrawError');
  const withdrawErrorText = $('#withdrawErrorText');

  // Summary
  const sumBank    = $('#sumBank');
  const sumAccount = $('#sumAccount');
  const sumAmount  = $('#sumAmount');
  const sumFee     = $('#sumFee');
  const sumReceive = $('#sumReceive');

  // Selected bank display
  const selectedBankCard    = $('#selectedBankCard');
  const selectedBankName    = $('#selectedBankName');
  const selectedBankAccount = $('#selectedBankAccount');

  // Confirm modal
  const confirmModal       = $('#confirmModal');
  const cancelWithdrawBtn  = $('#cancelWithdrawBtn');
  const confirmWithdrawBtn = $('#confirmWithdrawBtn');
  const confirmModalError  = $('#confirmModalError');
  const confirmModalErrorText = $('#confirmModalErrorText');
  const cBank    = $('#cBank');
  const cAccount = $('#cAccount');
  const cName    = $('#cName');
  const cAmount  = $('#cAmount');
  const cFee     = $('#cFee');
  const cReceive = $('#cReceive');

  // Processing modal
  const processingModal = $('#processingModal');

  // Bank modal
  const bankModalOverlay  = $('#bankModal');
  const openBankModalBtn  = $('#openBankModal');
  const closeBankModalBtn = $('#closeBankModalBtn');
  const closeBankSuccessBtn = $('#closeBankSuccessBtn');
  const backToStep1Btn    = $('#backToStep1Btn');

  // Bank modal steps
  const bankStep1  = $('#bankStep1');
  const bankStep2  = $('#bankStep2');
  const bankStep3  = $('#bankStep3');
  const bankCloseRow = $('#bankCloseRow');
  const step1Dot   = $('#step1Dot');
  const step2Dot   = $('#step2Dot');
  const step3Dot   = $('#step3Dot');
  const stepLine1  = $('#stepLine1');
  const stepLine2  = $('#stepLine2');

  // Bank form
  const bankSelect     = $('#bankSelect');
  const acctNumber     = $('#acctNumber');
  const lookupBtn      = $('#lookupBtn');
  const lookupBtnText  = $('#lookupBtnText');
  const sendCodeBtn    = $('#sendCodeBtn');
  const sendCodeBtnText = $('#sendCodeBtnText');
  const lookupResult   = $('#lookupResult');
  const lookupName     = $('#lookupName');
  const lookupBankName = $('#lookupBankName');
  const lookupMsg      = $('#lookupMsg');
  const verifyCode     = $('#verifyCode');
  const verifyBankBtn  = $('#verifyBankBtn');
  const verifyBankBtnText = $('#verifyBankBtnText');
  const verifyMsg      = $('#verifyMsg');

  // Toast
  const toastEl = $('#toastNotification');

  /* ─────────────────────────────────────────────
     STATE
     ───────────────────────────────────────────── */
  let requestId;
  let lookupState  = null;
  let toastTimer   = null;
  let accountsList = [];

  /* ─────────────────────────────────────────────
     HELPERS (your exact original)
     ───────────────────────────────────────────── */
  const ngn = n => '₦' + Number(n || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });

  const onlyDigits = s => String(s || '').replace(/\D+/g, '');

  let rates;
  try{rates=(await (await fetch('/api/pricing/meta',{cache:'no-store'})).json()).meta.withdrawal}catch{}
  if(!rates || ![rates.flat,rates.threshold,rates.percent].every(x=>x!=null && x!=='' && Number.isFinite(Number(x)) && Number(x)>=0)){rates=null;document.getElementById('feeSchedule').textContent='Rates unavailable. Reload before withdrawing.';if(amountInput)amountInput.disabled=true;}
  else document.getElementById('feeSchedule').textContent=`Fee: ${ngn(rates.flat)} up to ${ngn(rates.threshold)}, then ${rates.percent}% above that threshold.`;
  const calcFee = a=> !rates?NaN:a>rates.threshold ? Number((a*rates.percent/100).toFixed(2)):Number(rates.flat);

  /* ─────────────────────────────────────────────
     TOAST SYSTEM (SS Fashion)
     ───────────────────────────────────────────── */
  function showToast(type, title, message) {
    if (!toastEl) {
      if (typeof Common !== 'undefined' && Common.toast) {
        Common.toast(message || title);
      }
      return;
    }

    if (toastTimer) clearTimeout(toastTimer);

    const icons = {
      success: 'bi-check-circle-fill',
      error:   'bi-exclamation-circle-fill',
      warning: 'bi-exclamation-triangle-fill',
      info:    'bi-info-circle-fill'
    };

    toastEl.className = `toast-notification ${type}`;

    const iconEl  = toastEl.querySelector('.toast-icon i');
    const titleEl = toastEl.querySelector('.toast-title');
    const msgEl   = toastEl.querySelector('.toast-message');

    if (iconEl)  iconEl.className    = `bi ${icons[type] || icons.info}`;
    if (titleEl) titleEl.textContent = title;
    if (msgEl)   msgEl.textContent   = message;

    setTimeout(() => toastEl.classList.add('show'), 50);
    toastTimer = setTimeout(() => hideToast(), 5000);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
    if (toastTimer) clearTimeout(toastTimer);
  }

  window.hideToast = hideToast;

  // Simple wrapper (matches old API)
  const toast = (m, type = 'info') => showToast(type, type.charAt(0).toUpperCase() + type.slice(1), m);

  /* ─────────────────────────────────────────────
     MODAL HELPERS
     ───────────────────────────────────────────── */
  function openModal(el) {
    if (!el) return;
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(el) {
    if (!el) return;
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
    const anyOpen = document.querySelector('.modal-overlay.open, .bank-modal-overlay.open');
    if (!anyOpen) document.body.style.overflow = '';
  }

  function showProcessing() {
    if (processingModal) {
      processingModal.classList.add('show');
      document.body.style.overflow = 'hidden';
    }
  }

  function hideProcessing() {
    if (processingModal) {
      processingModal.classList.remove('show');
      const anyOpen = document.querySelector('.modal-overlay.open, .bank-modal-overlay.open');
      if (!anyOpen) document.body.style.overflow = '';
    }
  }

  /* ─────────────────────────────────────────────
     ERROR HELPERS
     ───────────────────────────────────────────── */
  function showError(msg) {
    if (withdrawErrorText) withdrawErrorText.textContent = msg;
    if (withdrawError) withdrawError.classList.add('show');
    setTimeout(() => { if (withdrawError) withdrawError.classList.remove('show'); }, 6000);
  }

  function clearError() {
    if (withdrawError) withdrawError.classList.remove('show');
  }

  /* ─────────────────────────────────────────────
     API HELPER (your exact original)
     ───────────────────────────────────────────── */
  const apiBase = '/api/withdrawal';

  async function api(path, opts = {}) {
    const r = await (path==='/request'?Atlas.checkout:window.fetch.bind(window))(apiBase + path, {
      method:      opts.method || 'GET',
      headers:     { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      body:        opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'include'
    });
    const data = await r.json().catch(() => ({}));
    if(path==='/request'&&data.error?.code==='service_unavailable')throw Error(data.message);
    if(path==='/request'&&r.status===400&&data.status==='refunded')return data;
    if(path==='/request' && (r.status===202 || r.status>=500 || data.success==null || (r.ok&&data.status!=='success')))return {processing:true,msg:'Not confirmed. Check history before trying again.'};
    if (!r.ok || data.success === false) {
      throw new Error(data.msg || data.message || 'Request failed');
    }
    return data;
  }

  /* ─────────────────────────────────────────────
     LOAD BANKS (your exact original)
     ───────────────────────────────────────────── */
  async function loadBanks() {
    try {
      bankSelect.innerHTML = '<option value="">Loading banks...</option>';
      const r = await api('/banks');
      bankSelect.innerHTML =
        '<option value="">Select your bank</option>' +
        (r.banks || []).map(b =>
          `<option value="${b.bank_code}">${b.bank_name}</option>`
        ).join('');
    } catch (e) {
      bankSelect.innerHTML = '<option value="">Failed to load banks</option>';
      console.error('Load banks error:', e);
    }
  }

  /* ─────────────────────────────────────────────
     LOAD ACCOUNTS (your exact original + new UI)
     ───────────────────────────────────────────── */
  async function loadAccounts() {
    try {
      const r = await api('/my-accounts');
      accountsList = r.accounts || [];

      if (!accountsList.length) {
        verifiedAccounts.innerHTML =
          '<option value="">No verified accounts — add one above</option>';
        if (selectedBankCard) selectedBankCard.classList.remove('show');
      } else {
        verifiedAccounts.innerHTML = accountsList.map(a =>
          `<option value="${a.id}" data-bank="${a.bank_name}" data-acct="${a.account_number}" data-name="${a.account_name}">
            ${a.bank_name} • ${a.account_number} • ${a.account_name}${a.is_default ? ' ✓' : ''}
          </option>`
        ).join('');

        // Show first account by default
        updateSelectedBankCard();
      }

      updateSummary();
    } catch (e) {
      verifiedAccounts.innerHTML = '<option value="">Failed to load accounts</option>';
      console.error('Load accounts error:', e);
    }
  }

  /* ─────────────────────────────────────────────
     UPDATE SELECTED BANK CARD (new UI)
     ───────────────────────────────────────────── */
  function updateSelectedBankCard() {
    const selected = verifiedAccounts.options[verifiedAccounts.selectedIndex];
    if (!selected || !selected.value) {
      if (selectedBankCard) selectedBankCard.classList.remove('show');
      return;
    }

    const bankN = selected.dataset.bank || '';
    const acctN = selected.dataset.acct || '';

    if (selectedBankName)    selectedBankName.textContent    = bankN;
    if (selectedBankAccount) selectedBankAccount.textContent = acctN;
    if (selectedBankCard)    selectedBankCard.classList.add('show');
  }

  verifiedAccounts?.addEventListener('change', () => {
    updateSelectedBankCard();
    updateSummary();
  });

  /* ─────────────────────────────────────────────
     LOAD RECENT (your exact original + new UI)
     ───────────────────────────────────────────── */
  async function loadRecent() {
    if (!recentList) return;

    try {
      const r     = await api('/recent');
      const items = r.items || [];

      if (!items.length) {
        recentList.innerHTML = `
          <div class="empty-state">
            <i class="bi bi-inbox"></i>
            <p>No recent withdrawals yet</p>
          </div>
        `;
        return;
      }

      recentList.innerHTML = items.map(tx => {
        const sc=IAState.tone(tx.status);
        const si = sc === 'success' ? 'check' : sc === 'pending' ? 'clock' : 'x';

        const timeAgo = (() => {
          if (!tx.created_at) return '';
          const diff = Date.now() - new Date(tx.created_at).getTime();
          const m    = Math.floor(diff / 60000);
          const h    = Math.floor(diff / 3600000);
          const d    = Math.floor(diff / 86400000);
          if (m < 1)  return 'Just now';
          if (m < 60) return `${m}m ago`;
          if (h < 24) return `${h}h ago`;
          return `${d}d ago`;
        })();

        return `
          <div class="tx-item">
            <div class="tx-icon">
              <i class="bi bi-bank"></i>
            </div>
            <div class="tx-details">
              <div class="tx-name">Withdrawal</div>
              <div class="tx-meta">
                ${tx.transaction_ref ? `<span>${tx.transaction_ref}</span><span>•</span>` : ''}
                ${timeAgo ? `<span>${timeAgo}</span>` : ''}
                ${tx.message ? `<span>•</span><span>${tx.message}</span>` : ''}
              </div>
            </div>
            <div class="tx-right">
              <div class="tx-amount">
                ${ngn(tx.amount)}
                ${tx.fee ? `<span data-ui="s36bcd919"> + ${ngn(tx.fee)} fee</span>` : ''}
              </div>
              <span class="tx-status ${sc}">
                <i class="bi bi-${si}"></i> ${IAState.label(tx.status)}
              </span>
            </div>
          </div>
        `;
      }).join('');

    } catch (e) {
      recentList.innerHTML = `
        <div class="empty-state">
          <i class="bi bi-exclamation-triangle"></i>
          <p>Failed to load recent withdrawals</p>
        </div>
      `;
      console.error('Load recent error:', e);
    }
  }

  /* ─────────────────────────────────────────────
     FEE CALCULATION + SUMMARY UPDATE (your original + new UI)
     ───────────────────────────────────────────── */
  function updateFee() {
    const a = Number(amountInput?.value || 0);

    if (rates && a >= 100) {
      const fee     = calcFee(a);
      const receive = a + fee;

      if (feeInfo)  feeInfo.textContent  = `Fee: ${ngn(fee)}`;
      if (feeTotal) feeTotal.textContent = `Total debit: ${ngn(receive)}`;

      if (sumFee)     sumFee.textContent     = ngn(fee);
      if (sumReceive) sumReceive.textContent = ngn(receive);
    } else {
      if (feeInfo)  feeInfo.textContent  = 'Enter amount to see fee';
      if (feeTotal) feeTotal.textContent = '';

      if (sumFee)     sumFee.textContent     = '₦0';
      if (sumReceive) sumReceive.textContent = '₦0';
    }

    if (sumAmount) sumAmount.textContent = a > 0 ? ngn(a) : '₦0';

    validateWithdrawForm();
  }

  function updateSummary() {
    const selected = verifiedAccounts?.options[verifiedAccounts.selectedIndex];
    const bankN    = selected?.dataset?.bank || '-';
    const acctN    = selected?.dataset?.acct || '-';

    if (sumBank)    sumBank.textContent    = bankN;
    if (sumAccount) sumAccount.textContent = acctN;

    updateFee();
  }

  amountInput?.addEventListener('input', updateFee);

  /* ─────────────────────────────────────────────
     QUICK AMOUNTS (new)
     ───────────────────────────────────────────── */
  document.querySelectorAll('.quick-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.quick-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (amountInput) amountInput.value = btn.dataset.amount;
      updateFee();
    });
  });

  amountInput?.addEventListener('input', () => {
    const val = parseInt(amountInput.value);
    document.querySelectorAll('.quick-btn').forEach(b => {
      b.classList.toggle('active', parseInt(b.dataset.amount) === val);
    });
  });

  /* ─────────────────────────────────────────────
     PIN TOGGLE (new)
     ───────────────────────────────────────────── */
  pinToggle?.addEventListener('click', () => {
    if (!pinInput) return;
    const isPass = pinInput.type === 'password';
    pinInput.type = isPass ? 'text' : 'password';
    const icon = pinToggle.querySelector('i');
    if (icon) icon.className = `bi bi-eye${isPass ? '-slash' : ''}`;
  });

  pinInput?.addEventListener('input', () => {
    pinInput.value = onlyDigits(pinInput.value).slice(0, 4);
    validateWithdrawForm();
  });

  /* ─────────────────────────────────────────────
     VALIDATE FORM (new)
     ───────────────────────────────────────────── */
  function validateWithdrawForm() {
    const amount = Number(amountInput?.value || 0);
    const pin    = pinInput?.value || '';
    const acct   = verifiedAccounts?.value || '';

    const isValid = acct && amount >= 100 && /^\d{4}$/.test(pin);
    if (withdrawBtn) withdrawBtn.disabled = !isValid;
    return isValid;
  }

  verifiedAccounts?.addEventListener('change', validateWithdrawForm);
  pinInput?.addEventListener('input', validateWithdrawForm);

  /* ─────────────────────────────────────────────
     WITHDRAW BUTTON → OPEN CONFIRM MODAL
     ───────────────────────────────────────────── */
  withdrawBtn?.addEventListener('click', () => {
    clearError();

    const account_id = verifiedAccounts?.value;
    const amount     = Number(amountInput?.value || 0);
    const pin        = (pinInput?.value || '').trim();
    const selected   = verifiedAccounts?.options[verifiedAccounts?.selectedIndex];

    if (!account_id) { showError('Please select a verified account.'); return; }
    if (!amount || amount < 100) { showError('Minimum withdrawal is ₦100.'); return; }
    if (!/^\d{4}$/.test(pin)) { showError('Enter your 4-digit wallet PIN.'); return; }

    if(!rates)return showError('Pricing unavailable');
    const fee     = calcFee(amount);
    const receive = amount + fee;

    // Populate confirm modal
    if (cBank)    cBank.textContent    = selected?.dataset?.bank || '-';
    if (cAccount) cAccount.textContent = selected?.dataset?.acct || '-';
    if (cName)    cName.textContent    = selected?.dataset?.name || '-';
    if (cAmount)  cAmount.textContent  = ngn(amount);
    if (cFee)     cFee.textContent     = ngn(fee);
    if (cReceive) cReceive.textContent = ngn(receive);

    if (confirmModalError) confirmModalError.classList.remove('show');

    openModal(confirmModal);
  });

  /* ─────────────────────────────────────────────
     CANCEL WITHDRAW
     ───────────────────────────────────────────── */
  cancelWithdrawBtn?.addEventListener('click', () => closeModal(confirmModal));

  confirmModal?.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeModal(confirmModal);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal(confirmModal);
      closeModal(bankModalOverlay);
    }
  });

  /* ─────────────────────────────────────────────
     CONFIRM & WITHDRAW (your exact original API call)
     ───────────────────────────────────────────── */
  confirmWithdrawBtn?.addEventListener('click', async () => {
    // Your exact original variables
    const account_id = verifiedAccounts?.value;
    const amount     = Number(amountInput?.value || 0);
    const pin        = (pinInput?.value || '').trim();

    const origHTML = confirmWithdrawBtn.innerHTML;
    confirmWithdrawBtn.disabled = true;
    confirmWithdrawBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Processing...';

    closeModal(confirmModal);
    showProcessing();

    try {
      // YOUR EXACT API CALL
      const r = await api('/request', {
        method: 'POST',
        body:   { amount, pin, account_id,quoted:{web_cutoff:rates.threshold,web_small:rates.flat,web_withdraw:rates.percent} }
      });

      hideProcessing();

      requestId=null;
      if(r.status==='refunded')Atlas.result('Wallet credited',r.msg,'info');else showToast(r.processing?'info':'success',r.processing?'Awaiting bank confirmation':'Withdrawal completed', r.msg || `Request submitted • Ref: ${r.requestId || '-'}`);

      // Reset form
      if (amountInput) amountInput.value = '';
      if (pinInput)    pinInput.value    = '';
      document.querySelectorAll('.quick-btn').forEach(b => b.classList.remove('active'));
      updateFee();
      validateWithdrawForm();

      // Reload
      await loadRecent();

      if (typeof Common !== 'undefined') {
        await Common.loadDashboardPieces?.();
        Common.confettiBurst?.();
      }

    } catch (e) {
      hideProcessing();

      showToast('error','Withdrawal not confirmed',e.message||'Check transaction history before trying again.');
      if(pinInput)pinInput.value='';
    } finally {
      confirmWithdrawBtn.disabled = false;
      confirmWithdrawBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     REFRESH
     ───────────────────────────────────────────── */
  refreshBtn?.addEventListener('click', async () => {
    if (refreshBtn) {
      const orig = refreshBtn.innerHTML;
      refreshBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Refreshing...';
      refreshBtn.disabled = true;
      await Promise.all([loadAccounts(), loadRecent()]);
      refreshBtn.innerHTML = orig;
      refreshBtn.disabled = false;
    }
    showToast('success', 'Refreshed!', 'Data updated successfully');
  });

  /* ─────────────────────────────────────────────
     BANK MODAL OPEN
     ───────────────────────────────────────────── */
  openBankModalBtn?.addEventListener('click', async () => {
    // Reset everything
    resetBankModal();
    openModal(bankModalOverlay);
    await loadBanks();
  });

  /* ─────────────────────────────────────────────
     BANK MODAL CLOSE
     ───────────────────────────────────────────── */
  closeBankModalBtn?.addEventListener('click', () => closeModal(bankModalOverlay));

  closeBankSuccessBtn?.addEventListener('click', () => {
    closeModal(bankModalOverlay);
    loadAccounts();
  });

  bankModalOverlay?.addEventListener('click', (e) => {
    if (e.target === bankModalOverlay) closeModal(bankModalOverlay);
  });

  /* ─────────────────────────────────────────────
     BANK MODAL STEP NAVIGATION
     ───────────────────────────────────────────── */
  function goToStep(step) {
    bankStep1.style.display  = step === 1 ? 'block' : 'none';
    bankStep2.style.display  = step === 2 ? 'block' : 'none';
    bankStep3.style.display  = step === 3 ? 'block' : 'none';
    bankCloseRow.style.display = step === 3 ? 'none' : 'block';

    // Step dots
    if (step1Dot) {
      step1Dot.className = `step-dot ${step === 1 ? 'active' : 'done'}`;
      step1Dot.innerHTML = step > 1 ? '<i class="bi bi-check" data-ui="s8113a013"></i>' : '1';
    }
    if (step2Dot) {
      step2Dot.className = `step-dot ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`;
      step2Dot.innerHTML = step > 2 ? '<i class="bi bi-check" data-ui="s8113a013"></i>' : '2';
    }
    if (step3Dot) {
      step3Dot.className = `step-dot ${step === 3 ? 'done' : ''}`;
      step3Dot.innerHTML = step === 3 ? '<i class="bi bi-check" data-ui="s8113a013"></i>' : '3';
    }

    // Step lines
    if (stepLine1) stepLine1.className = `step-line ${step > 1 ? 'done' : ''}`;
    if (stepLine2) stepLine2.className = `step-line ${step > 2 ? 'done' : ''}`;
  }

  backToStep1Btn?.addEventListener('click', () => goToStep(1));

  /* ─────────────────────────────────────────────
     RESET BANK MODAL
     ───────────────────────────────────────────── */
  function resetBankModal() {
    if (acctNumber)  acctNumber.value  = '';
    if (verifyCode)  verifyCode.value  = '';
    if (lookupResult) lookupResult.classList.remove('show');

    showBankMsg(lookupMsg, '', '');
    showBankMsg(verifyMsg, '', '');

    lookupState = null;

    if (sendCodeBtn)  sendCodeBtn.disabled  = true;
    if (verifyBankBtn) verifyBankBtn.disabled = true;

    goToStep(1);
  }

  /* ─────────────────────────────────────────────
     BANK MSG HELPER
     ───────────────────────────────────────────── */
  function showBankMsg(el, type, message) {
    if (!el) return;
    if (!message) { el.className = 'bank-msg'; el.innerHTML = ''; return; }

    const icons = { info:'bi-clock',success: 'bi-check-circle-fill', error: 'bi-exclamation-circle-fill' };
    el.className = `bank-msg show ${type}`;
    el.innerHTML = `<i class="bi ${icons[type] || 'bi-info-circle-fill'}"></i> ${message}`;
  }

  /* ─────────────────────────────────────────────
     ACCOUNT LOOKUP (your exact original)
     ───────────────────────────────────────────── */
  lookupBtn?.addEventListener('click', async () => {
    if (lookupResult) lookupResult.classList.remove('show');
    if (sendCodeBtn)  sendCodeBtn.disabled  = true;

    showBankMsg(lookupMsg, '', '');

    const bank_code      = bankSelect?.value;
    const account_number = onlyDigits(acctNumber?.value || '');

    if (!bank_code) {
      showBankMsg(lookupMsg, 'error', 'Please select a bank.');
      return;
    }

    if (account_number.length !== 10) {
      showBankMsg(lookupMsg, 'error', 'Enter a valid 10-digit account number.');
      return;
    }

    const origHTML = lookupBtn.innerHTML;
    lookupBtn.disabled = true;
    lookupBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Looking up...';

    try {
      // YOUR EXACT API CALL
      const r = await api('/lookup-account', {
        method: 'POST',
        body:   { bank_code, account_number }
      });

      lookupState = {
        account_name:   r.account_name,
        account_number,
        bank_code
      };

      // Show result
      if (lookupName)     lookupName.textContent     = r.account_name;
      if (lookupBankName) lookupBankName.textContent  = bankSelect?.options[bankSelect?.selectedIndex]?.text || '';
      if (lookupResult)   lookupResult.classList.add('show');

      if (sendCodeBtn) sendCodeBtn.disabled = false;

      showBankMsg(lookupMsg, 'success', 'Account found! Click "Send Code" to continue.');

    } catch (e) {
      lookupState = null;
      showBankMsg(lookupMsg, 'error', e.message || 'Lookup failed. Check account number.');
    } finally {
      lookupBtn.disabled = false;
      lookupBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     SEND CODE (your exact original)
     ───────────────────────────────────────────── */
  sendCodeBtn?.addEventListener('click', async () => {
    if (!lookupState) return;

    const origHTML = sendCodeBtn.innerHTML;
    sendCodeBtn.disabled = true;
    sendCodeBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Sending...';

    showBankMsg(lookupMsg, '', '');

    try {
      // YOUR EXACT API CALL
      const r = await api('/save-account-init', {
        method: 'POST',
        body:   lookupState
      });

      showToast('info', 'Code Sent!', (r.msg || 'Code sent') + ' · Check your email.');

      // Go to step 2
      goToStep(2);
      showBankMsg(verifyMsg, 'success', 'Code sent! Check your registered email.');

    } catch (e) {
      showBankMsg(lookupMsg, 'error', e.message || 'Failed to send code. Try again.');
    } finally {
      sendCodeBtn.disabled = false;
      sendCodeBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     VERIFY BANK CODE (your exact original)
     ───────────────────────────────────────────── */
  verifyBankBtn?.addEventListener('click', async () => {
    if (!lookupState) return;

    const token = (verifyCode?.value || '').trim();
    if (token.length !== 6) {
      showBankMsg(verifyMsg, 'error', 'Enter the 6-digit code sent to your email.');
      return;
    }

    const origHTML = verifyBankBtn.innerHTML;
    verifyBankBtn.disabled = true;
    verifyBankBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Verifying...';

    showBankMsg(verifyMsg, '', '');

    try {
      // YOUR EXACT API CALL
      const r = await api('/verify-account-token', {
        method: 'POST',
        body:   {
          account_number: lookupState.account_number,
          token
        }
      });

      // Go to success step
      goToStep(3);

      showToast('success', 'Bank Verified!', r.msg || 'Your bank account has been verified.');

      // Reload accounts in background
      await loadAccounts();

    } catch (e) {
      showBankMsg(verifyMsg, 'error', e.message || 'Verification failed. Check the code and try again.');
    } finally {
      verifyBankBtn.disabled = false;
      verifyBankBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     ONLY ALLOW DIGITS IN VERIFY CODE
     ───────────────────────────────────────────── */
  verifyCode?.addEventListener('input', () => {
    verifyCode.value = onlyDigits(verifyCode.value).slice(0, 6);
  });

  acctNumber?.addEventListener('input', () => {
    acctNumber.value = onlyDigits(acctNumber.value).slice(0, 10);
    // Reset lookup state when account changes
    lookupState = null;
    if (lookupResult) lookupResult.classList.remove('show');
    if (sendCodeBtn)  sendCodeBtn.disabled = true;
  });

  /* ─────────────────────────────────────────────
     COPY UID (your exact original)
     ───────────────────────────────────────────── */
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = $('#userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try {
        await navigator.clipboard.writeText(uid);
        showToast('success', 'Copied!', 'UID copied to clipboard');
      } catch (_) {
        showToast('error', 'Failed', 'Could not copy UID');
      }
    }
  });

  /* ─────────────────────────────────────────────
     INIT
     ───────────────────────────────────────────── */
  goToStep(1);
  await loadAccounts();
  await loadRecent();
  validateWithdrawForm();

  console.log('💸 Withdraw page initialized!');

});
