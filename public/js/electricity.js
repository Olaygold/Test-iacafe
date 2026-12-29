/* ═══════════════════════════════════════════════════════════════════════
   /js/electricity.js - SS FASHION (Merged)
   ─ Keeps your exact working backend API calls
   ─ Updated for new HTML element IDs + casino-style UI
   ═══════════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {
  /* ─────────────────────────────────────────────
     COMMON INIT
     ───────────────────────────────────────────── */
  if (typeof Common !== 'undefined') {
    Common.greet?.();
    await Common.loadOffcanvas?.();
    await Common.loadDashboardPieces?.();
  } else {
    // Fallback greeting
    const h = new Date().getHours();
    const el = document.getElementById('greetingText');
    if (el)
      el.textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + '!';
  }

  /* ─────────────────────────────────────────────
     ELEMENTS
     ───────────────────────────────────────────── */

  // Hidden inputs (populated by card clicks)
  const serviceIdInput = document.getElementById('serviceId');
  const variationInput = document.getElementById('variationId');

  // Visible inputs
  const customerIdInput = document.getElementById('customerId');
  const amountInput = document.getElementById('amount');
  const pinInput = document.getElementById('pin');

  // Buttons
  const verifyBtn = document.getElementById('verifyBtn');
  const payBtn = document.getElementById('payBtn');
  const payBtnText = document.getElementById('payBtnText');
  const copyTokenBtn = document.getElementById('copyTokenBtn');
  const pinToggle = document.getElementById('pinToggle');

  // Cards / Sections
  const customerCard = document.getElementById('customerCard');
  const paySection = document.getElementById('paySection');
  const tokenBox = document.getElementById('tokenBox');
  const recentTxBox = document.getElementById('recentTx');

  // Customer display
  const vName = document.getElementById('vName');
  const vAddress = document.getElementById('vAddress');
  const vMeter = document.getElementById('vMeter');
  const vAccount = document.getElementById('vAccount');
  const vBand = document.getElementById('vBand');
  const vMin = document.getElementById('vMin');
  const vMax = document.getElementById('vMax');

  // Token display
  const tToken = document.getElementById('tToken');
  const tUnits = document.getElementById('tUnits');
  const tStatus = document.getElementById('tStatus');
  const tAmount = document.getElementById('tAmount');

  // Summary
  const sumDisco = document.getElementById('sumDisco');
  const sumType = document.getElementById('sumType');
  const sumMeter = document.getElementById('sumMeter');
  const sumCustomer = document.getElementById('sumCustomer');
  const sumAmount = document.getElementById('sumAmount');

  // Errors
  const formError = document.getElementById('formError');
  const formErrorText = document.getElementById('formErrorText');

  // Quick amounts
  const quickAmounts = document.getElementById('quickAmounts');

  // Modals
  const confirmModal = document.getElementById('confirmModal');
  const processingModal = document.getElementById('processingModal');
  const cancelBtn = document.getElementById('cancelBtn');
  const confirmPayBtn = document.getElementById('confirmPayBtn');
  const confirmError = document.getElementById('confirmError');
  const confirmErrorText = document.getElementById('confirmErrorText');

  // Confirm display
  const cDisco = document.getElementById('cDisco');
  const cType = document.getElementById('cType');
  const cMeter = document.getElementById('cMeter');
  const cCustomer = document.getElementById('cCustomer');
  const cAmount = document.getElementById('cAmount');

  // Toast
  const toastEl = document.getElementById('toastNotification');

  /* ─────────────────────────────────────────────
     STATE (from your original)
     ───────────────────────────────────────────── */
  let verifyData = null,
    submission = null;
  function quoteLabel(amount) {
    const rate = Number(verifyData?.discount_rate);
    if (!Number.isFinite(rate)) return money(amount);
    const discount = Math.round((Math.round(amount * 100) * Math.round(rate * 100)) / 10000) / 100;
    return `${money(amount)} · wallet debit ${money(amount - discount)} (${rate}% off)`;
  }
  let selectedDisco = '';
  let selectedDiscoName = '';
  let selectedType = '';
  let toastTimer = null;

  /* ─────────────────────────────────────────────
     DISCO NAMES MAP
     ───────────────────────────────────────────── */
  const DISCO_NAMES = {
    'ikeja-electric': 'Ikeja (IKEDC)',
    'eko-electric': 'Eko (EKEDC)',
    'kano-electric': 'Kano (KEDCO)',
    'portharcourt-electric': 'Port Harcourt (PHED)',
    'jos-electric': 'Jos (JED)',
    'ibadan-electric': 'Ibadan (IBEDC)',
    'kaduna-electric': 'Kaduna (KAEDCO)',
    'abuja-electric': 'Abuja (AEDC)',
    'enugu-electric': 'Enugu (EEDC)',
    'benin-electric': 'Benin (BEDC)',
    'aba-electric': 'Aba (ABA Power)',
    'yola-electric': 'Yola (YEDC)',
  };

  /* ─────────────────────────────────────────────
     HELPERS (from your original)
     ───────────────────────────────────────────── */
  const money = (n) => '₦' + Number(n || 0).toLocaleString();
  const onlyDigits = (s) => String(s || '').replace(/\D/g, '');
  const isValidPin = (p) => /^\d{4}$/.test(p);

  /* ─────────────────────────────────────────────
     TOAST SYSTEM (new SS fashion)
     ───────────────────────────────────────────── */
  function showToast(type, title, message) {
    if (!toastEl) {
      // Fallback to old toast or Common.toast
      if (typeof Common !== 'undefined' && Common.toast) {
        Common.toast(message || title);
      }
      return;
    }

    if (toastTimer) clearTimeout(toastTimer);

    const icons = {
      success: 'bi-check-circle-fill',
      error: 'bi-exclamation-circle-fill',
      warning: 'bi-exclamation-triangle-fill',
      info: 'bi-info-circle-fill',
    };

    toastEl.className = `toast-notification ${type}`;

    const iconEl = toastEl.querySelector('.toast-icon i');
    const titleEl = toastEl.querySelector('.toast-title');
    const msgEl = toastEl.querySelector('.toast-message');

    if (iconEl) iconEl.className = `bi ${icons[type] || icons.info}`;
    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;

    setTimeout(() => toastEl.classList.add('show'), 50);
    toastTimer = setTimeout(() => hideToast(), 5000);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
    if (toastTimer) clearTimeout(toastTimer);
  }

  window.hideToast = hideToast;

  // Simple toast wrapper (matches old API)
  function toast(msg) {
    showToast('info', 'Notice', msg);
  }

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
    if (!document.querySelector('.modal-overlay.open, .processing-overlay.show')) {
      document.body.style.overflow = '';
    }
  }

  function showProcessing() {
    if (processingModal) {
      processingModal.classList.add('show');
      processingModal.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    }
  }

  function hideProcessing() {
    if (processingModal) {
      processingModal.classList.remove('show');
      processingModal.setAttribute('aria-hidden', 'true');
      if (!document.querySelector('.modal-overlay.open')) {
        document.body.style.overflow = '';
      }
    }
  }

  /* ─────────────────────────────────────────────
     ERROR HELPERS
     ───────────────────────────────────────────── */
  function showError(msg) {
    if (formErrorText) formErrorText.textContent = msg;
    if (formError) formError.classList.add('show');
    setTimeout(clearError, 6000);
  }

  function clearError() {
    if (formError) formError.classList.remove('show');
  }

  /* ─────────────────────────────────────────────
     DISCO CARD SELECTION (new - replaces dropdown)
     ───────────────────────────────────────────── */
  const discoGrid = document.getElementById('discoGrid');

  discoGrid?.addEventListener('click', (e) => {
    const card = e.target.closest('.disco-card');
    if (!card) return;

    document.querySelectorAll('.disco-card').forEach((c) => c.classList.remove('active'));
    card.classList.add('active');

    selectedDisco = card.dataset.value || '';
    selectedDiscoName = DISCO_NAMES[selectedDisco] || selectedDisco;

    if (serviceIdInput) serviceIdInput.value = selectedDisco;

    // Reset verify when disco changes (your original logic)
    resetVerify();
    updateSummary();
  });

  // Keyboard
  discoGrid?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('.disco-card');
      if (card) {
        e.preventDefault();
        card.click();
      }
    }
  });

  /* ─────────────────────────────────────────────
     METER TYPE SELECTION (new - replaces dropdown)
     ───────────────────────────────────────────── */
  document.querySelectorAll('.meter-card').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.meter-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      selectedType = card.dataset.type || '';
      if (variationInput) variationInput.value = selectedType;

      // Reset verify when type changes (your original logic)
      resetVerify();
      updateSummary();
    });

    card.addEventListener('keypress', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        card.click();
      }
    });
  });

  /* ─────────────────────────────────────────────
     METER INPUT CHANGE → RESET VERIFY (your logic)
     ───────────────────────────────────────────── */
  customerIdInput?.addEventListener('input', () => {
    // Only allow digits
    customerIdInput.value = onlyDigits(customerIdInput.value);
    resetVerify();
  });

  function resetVerify() {
    if (customerCard) customerCard.classList.remove('show');
    if (paySection) paySection.style.display = 'none';
    if (payBtn) payBtn.disabled = true;
    verifyData = null;
  }

  /* ─────────────────────────────────────────────
     QUICK AMOUNT BUTTONS (new)
     ───────────────────────────────────────────── */
  quickAmounts?.addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-btn');
    if (!btn) return;

    document.querySelectorAll('.quick-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (amountInput) amountInput.value = btn.dataset.amount;
    updateSummary();
    validatePayForm();
  });

  amountInput?.addEventListener('input', () => {
    document.querySelectorAll('.quick-btn').forEach((b) => b.classList.remove('active'));
    const val = parseInt(amountInput.value);
    document.querySelectorAll('.quick-btn').forEach((b) => {
      if (parseInt(b.dataset.amount) === val) b.classList.add('active');
    });
    updateSummary();
    validatePayForm();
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
    validatePayForm();
  });

  /* ─────────────────────────────────────────────
     UPDATE SUMMARY (new)
     ───────────────────────────────────────────── */
  function updateSummary() {
    if (sumDisco) sumDisco.textContent = selectedDiscoName || '-';
    if (sumType)
      sumType.textContent = selectedType
        ? selectedType.charAt(0).toUpperCase() + selectedType.slice(1)
        : '-';
    if (sumMeter) sumMeter.textContent = customerIdInput?.value || '-';
    if (sumCustomer) sumCustomer.textContent = verifyData?.customer_name || '-';

    const amt = parseFloat(amountInput?.value || 0);
    if (sumAmount) sumAmount.textContent = amt ? money(amt) : '₦0';
  }

  /* ─────────────────────────────────────────────
     VALIDATE PAY FORM (new)
     ───────────────────────────────────────────── */
  function validatePayForm() {
    const amount = parseFloat(amountInput?.value || 0);
    const pin = pinInput?.value || '';
    const min = Number(verifyData?.min_purchase_amount || 100);

    const isValid = selectedDisco && selectedType && verifyData && amount >= min && isValidPin(pin);

    if (payBtn) payBtn.disabled = !isValid;
    return isValid;
  }

  /* ─────────────────────────────────────────────
     VERIFY CUSTOMER (your exact API call)
     ───────────────────────────────────────────── */
  verifyBtn?.addEventListener('click', async () => {
    const service_id = selectedDisco || serviceIdInput?.value?.trim();
    const variation_id = selectedType || variationInput?.value?.trim();
    const customer_id = onlyDigits(customerIdInput?.value);

    if (!service_id) {
      showToast('warning', 'Select DISCO', 'Please select a DISCO provider.');
      return;
    }
    if (!variation_id) {
      showToast('warning', 'Select Type', 'Please select Prepaid or Postpaid.');
      return;
    }
    if (!customer_id) {
      showToast('warning', 'Enter Meter No.', 'Please enter your meter or account number.');
      return;
    }

    // Loading state
    verifyBtn.disabled = true;
    const origHTML = verifyBtn.innerHTML;
    verifyBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Verifying...';

    if (customerCard) customerCard.classList.remove('show');
    if (paySection) paySection.style.display = 'none';
    verifyData = null;

    showProcessing();

    try {
      // YOUR EXACT API CALL
      const r = await fetch('/api/electricity/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ service_id, variation_id, customer_id }),
      });

      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.msg || 'Verification failed');

      // YOUR EXACT DATA MAPPING
      verifyData = j.data || {};

      if (vName) vName.textContent = verifyData.customer_name || '-';
      if (vAddress) vAddress.textContent = verifyData.customer_address || '-';
      if (vMeter) vMeter.textContent = verifyData.meter_number || customer_id;
      if (vAccount) vAccount.textContent = verifyData.account_number || '-';
      if (vBand) vBand.textContent = verifyData.service_band || verifyData.band || '-';
      if (vMin) vMin.textContent = Number(verifyData.min_purchase_amount || 0).toLocaleString();
      if (vMax) vMax.textContent = Number(verifyData.max_purchase_amount || 0).toLocaleString();

      // Show customer card + pay section
      if (customerCard) customerCard.classList.add('show');
      if (paySection) paySection.style.display = 'block';
      if (payBtn) payBtn.disabled = true; // Wait for amount + pin

      updateSummary();

      showToast('success', 'Verified!', `Customer: ${verifyData.customer_name || 'Unknown'}`);

      // Scroll to pay section
      setTimeout(() => {
        paySection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 400);
    } catch (e) {
      if (customerCard) customerCard.classList.remove('show');
      if (paySection) paySection.style.display = 'none';
      if (payBtn) payBtn.disabled = true;
      verifyData = null;

      showToast('error', 'Verification Failed', e.message || 'Check the meter number and try again.');
    } finally {
      hideProcessing();
      verifyBtn.disabled = false;
      verifyBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     PAY BUTTON → OPEN CONFIRM MODAL (new flow)
     ───────────────────────────────────────────── */
  payBtn?.addEventListener('click', () => {
    clearError();

    const amount = Number(amountInput?.value || 0);
    const pin = pinInput?.value?.trim();

    const min = Number(verifyData?.min_purchase_amount || 0);
    const max = Number(verifyData?.max_purchase_amount || 0);

    if (!verifyData) {
      showError('Verify customer first');
      return;
    }
    if (!(amount > 0)) {
      showError('Enter a valid amount');
      return;
    }
    if (min && amount < min) {
      showError(`Minimum amount is ${money(min)}`);
      return;
    }
    if (max && amount > max) {
      showError(`Maximum amount is ${money(max)}`);
      return;
    }
    if (!isValidPin(pin)) {
      showError('Enter your 4-digit PIN');
      return;
    }

    // Populate confirm modal
    if (cDisco) cDisco.textContent = selectedDiscoName;
    if (cType) cType.textContent = selectedType.charAt(0).toUpperCase() + selectedType.slice(1);
    if (cMeter) cMeter.textContent = customerIdInput?.value || '-';
    if (cCustomer) cCustomer.textContent = verifyData.customer_name || '-';
    if (cAmount) cAmount.textContent = quoteLabel(amount);

    if (confirmError) confirmError.classList.remove('show');

    openModal(confirmModal);
  });

  /* ─────────────────────────────────────────────
     CANCEL MODAL
     ───────────────────────────────────────────── */
  cancelBtn?.addEventListener('click', () => closeModal(confirmModal));

  confirmModal?.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeModal(confirmModal);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal(confirmModal);
  });

  /* ─────────────────────────────────────────────
     CONFIRM & PAY (your exact API call)
     ───────────────────────────────────────────── */
  confirmPayBtn?.addEventListener('click', async () => {
    // YOUR EXACT VARIABLES
    const service_id = selectedDisco || serviceIdInput?.value?.trim();
    const variation_id = selectedType || variationInput?.value?.trim();
    const customer_id = onlyDigits(customerIdInput?.value);
    const amount = Number(amountInput?.value);
    const pin = pinInput?.value?.trim();

    // Disable button
    const origHTML = confirmPayBtn.innerHTML;
    confirmPayBtn.disabled = true;
    confirmPayBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Processing...';

    closeModal(confirmModal);
    showProcessing();

    try {
      // YOUR EXACT API CALL
      const intent = JSON.stringify([service_id, variation_id, customer_id, amount]);
      if (submission?.intent !== intent) submission = { intent, id: crypto.randomUUID() };
      const r = await fetch('/api/electricity/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          service_id,
          variation_id,
          customer_id,
          amount,
          pin,
          request_id: submission.id,
          quoted_rate: verifyData?.discount_rate,
        }),
      });

      const j = await r.json();
      if (['processing', 'pending', 'refunded'].includes(j.trx?.status)) {
        hideProcessing();
        if (pinInput) pinInput.value = '';
        const refunded = j.trx.status === 'refunded';
        if (refunded) submission = null;
        showToast('info', refunded ? 'Funds returned' : 'Payment pending', j.msg);
        loadDashboard();
        loadElectricityTransactions(5);
        return;
      }
      if (!r.ok || !j.success || j.trx?.status !== 'success')
        throw Error(j.msg || 'Check your history before retrying.');
      submission = null;

      hideProcessing();

      // YOUR EXACT DATA MAPPING
      const d = j.trx || {};
      if (tToken) tToken.textContent = d.token || '-';
      if (tUnits) tUnits.textContent = d.units || '-';
      if (tStatus) tStatus.textContent = d.status || '-';
      if (tAmount) tAmount.textContent = money(amount);

      if (tokenBox) tokenBox.classList.add('show');

      // Scroll to token
      setTimeout(() => {
        tokenBox?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 400);

      showToast(
        'success',
        'Payment confirmed',
        variation_id === 'prepaid' && !d.token ? 'Your token is pending. Check your receipt.' : j.msg,
      );

      // Reload wallet + transactions (your original logic)
      setTimeout(() => {
        if (typeof Common !== 'undefined' && Common.loadDashboardPieces) {
          Common.loadDashboardPieces();
        } else if (window.App?.loadHeader) {
          window.App.loadHeader();
        }
        loadDashboard();
        loadElectricityTransactions(5);
      }, 700);

      // Reset form
      resetPayForm();
    } catch (e) {
      hideProcessing();

      // Show error in confirm modal
      setTimeout(() => {
        if (confirmErrorText) confirmErrorText.textContent = e.message || 'Purchase failed.';
        if (confirmError) confirmError.classList.add('show');
        openModal(confirmModal);
      }, 150);

      showToast('error', 'Payment Failed', e.message || 'Please try again.');
    } finally {
      confirmPayBtn.disabled = false;
      confirmPayBtn.innerHTML = origHTML;
    }
  });

  /* ─────────────────────────────────────────────
     RESET PAY FORM
     ───────────────────────────────────────────── */
  function resetPayForm() {
    if (amountInput) amountInput.value = '';
    if (pinInput) pinInput.value = '';
    document.querySelectorAll('.quick-btn').forEach((b) => b.classList.remove('active'));
    clearError();
    updateSummary();
    if (payBtn) payBtn.disabled = true;
  }

  /* ─────────────────────────────────────────────
     COPY TOKEN (your original)
     ───────────────────────────────────────────── */
  copyTokenBtn?.addEventListener('click', async () => {
    const token = tToken?.textContent?.trim();
    if (!token || token === '-') return;

    try {
      await navigator.clipboard.writeText(token);
      showToast('success', 'Copied!', 'Token copied to clipboard');

      const origText = copyTokenBtn.innerHTML;
      copyTokenBtn.innerHTML = '<i class="bi bi-check-lg"></i> Copied!';
      setTimeout(() => {
        copyTokenBtn.innerHTML = origText;
      }, 2000);
    } catch (_) {
      showToast('error', 'Copy Failed', 'Please copy the token manually');
    }
  });

  /* ─────────────────────────────────────────────
     COPY UID (your original)
     ───────────────────────────────────────────── */
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = document.getElementById('userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try {
        await navigator.clipboard.writeText(uid);
        showToast('success', 'Copied!', 'UID copied to clipboard');
      } catch (_) {}
    }
  });

  /* ─────────────────────────────────────────────
     DASHBOARD HEADER (your original)
     ───────────────────────────────────────────── */
  async function loadDashboard() {
    try {
      const r = await fetch('/api/dashboard', { credentials: 'include' });
      const j = await r.json();
      if (!j.success) throw 0;

      const nameEl = document.getElementById('userNameHeader');
      const walletEl = document.getElementById('walletHeader');

      if (nameEl) nameEl.textContent = j.user.full_name;
      if (walletEl) walletEl.textContent = money(j.user.balance);

      // Offcanvas elements
      const drawerName = document.getElementById('userNameDrawer');
      const drawerEmail = document.getElementById('userEmailDrawer');
      const drawerUID = document.getElementById('userUIDDrawer');
      const drawerBalance = document.getElementById('walletBalanceDrawer');

      if (drawerName) drawerName.textContent = j.user.full_name;
      if (drawerEmail) drawerEmail.textContent = j.user.email;
      if (drawerUID) drawerUID.textContent = j.user.uid;
      if (drawerBalance) drawerBalance.textContent = money(j.user.balance);

      if (!j.user.hasPin) {
        showToast('warning', 'PIN Required', 'Please set your 4-digit PIN in Profile → Security');
      }
    } catch (_) {
      const nameEl = document.getElementById('userNameHeader');
      const walletEl = document.getElementById('walletHeader');
      if (nameEl) nameEl.textContent = 'Welcome';
      if (walletEl) walletEl.textContent = money(0);
    }
  }

  /* ─────────────────────────────────────────────
     RECENT TRANSACTIONS (your exact API call + new UI)
     ───────────────────────────────────────────── */
  function statusClass(s) {
    const t = (s || '').toLowerCase();
    if (t.includes('success') || t.includes('complet') || t.includes('deliver')) return 'success';
    if (t.includes('process') || t.includes('pending')) return 'pending';
    return 'failed';
  }

  function timeAgo(dateStr) {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    const m = Math.floor(diff / 60000);
    const h = Math.floor(diff / 3600000);
    const d = Math.floor(diff / 86400000);
    if (m < 1) return 'Just now';
    if (m < 60) return `${m}m ago`;
    if (h < 24) return `${h}h ago`;
    return `${d}d ago`;
  }

  async function loadElectricityTransactions(limit = 5) {
    if (!recentTxBox) return;

    try {
      // YOUR EXACT API CALL
      const r = await fetch(`/api/electricity/transactions?limit=${limit}`, {
        credentials: 'include',
      });
      const j = await r.json();

      if (!r.ok || !j.success) {
        recentTxBox.innerHTML = `
          <div class="empty-state">
            <i class="bi bi-exclamation-triangle"></i>
            <p>Failed to load transactions</p>
          </div>
        `;
        return;
      }

      const list = j.transactions || [];

      if (!list.length) {
        recentTxBox.innerHTML = `
          <div class="empty-state">
            <i class="bi bi-inbox"></i>
            <p>No electricity payments yet</p>
          </div>
        `;
        return;
      }

      // NEW SS Fashion render
      recentTxBox.innerHTML = list
        .map((tx) => {
          const sc = statusClass(tx.status);
          const si = sc === 'success' ? 'check' : sc === 'pending' ? 'clock' : 'x';
          const ta = timeAgo(tx.created_at);

          return `
          <div class="tx-item">
            <div class="tx-icon">
              <i class="bi bi-lightning-charge-fill"></i>
            </div>
            <div class="tx-details">
              <div class="tx-name">${tx.product || 'Electricity'}${tx.provider ? ' • ' + tx.provider : ''}</div>
              <div class="tx-meta">
                ${tx.token ? `<span>Token: ${tx.token}</span>` : ''}
                ${ta ? `<span>•</span><span>${ta}</span>` : ''}
              </div>
            </div>
            <div class="tx-right">
              <div class="tx-amount">${money(tx.amount_charged || tx.amount)}</div>
              <span class="tx-status ${sc}">
                <i class="bi bi-${si}"></i> ${tx.status || '-'}
              </span>
            </div>
          </div>
        `;
        })
        .join('');
    } catch (_) {
      recentTxBox.innerHTML = `
        <div class="empty-state">
          <i class="bi bi-exclamation-triangle"></i>
          <p>Failed to load transactions</p>
        </div>
      `;
    }
  }

  /* ─────────────────────────────────────────────
     INIT (your original)
     ───────────────────────────────────────────── */
  if (window.App?.loadHeader) window.App.loadHeader();
  loadDashboard();
  loadElectricityTransactions(5);

  console.log('⚡ Electricity page initialized!');
});
