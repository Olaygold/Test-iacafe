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
  // DOM REFS
  // ════════════════════════════════════════════════

  const networkGrid     = document.getElementById('networkGrid');
  const phoneInput      = document.getElementById('phoneInput');
  const btnStart        = document.getElementById('btnStart');
  const btnVerifyOtp    = document.getElementById('btnVerifyOtp');
  const btnTransfer     = document.getElementById('btnTransfer');
  const btnBackStep1    = document.getElementById('btnBackStep1');
  const btnNewSession   = document.getElementById('btnNewSession');
  const resendOtpLink   = document.getElementById('resendOtp');
  const amountInput     = document.getElementById('amountInput');
  const pinInput        = document.getElementById('pinInput');
  const quickAmounts    = document.getElementById('quickAmounts');
  const otpInputs       = document.querySelectorAll('.otp-input');
  const toast           = document.getElementById('toastNotification');
  const recentBox       = document.getElementById('recentTx');

  // Step panels
  const panels = {
    1: document.getElementById('panel-step1'),
    2: document.getElementById('panel-step2'),
    3: document.getElementById('panel-step3')
  };

  // Step indicator items
  const stepItems = [
    document.getElementById('stepItem1'),
    document.getElementById('stepItem2'),
    document.getElementById('stepItem3')
  ];
  const stepLines = [
    document.getElementById('stepLine1'),
    document.getElementById('stepLine2')
  ];

  // ════════════════════════════════════════════════
  // CONFIG — from server
  // ════════════════════════════════════════════════

  let CONFIG = {
    min_amount: 100,
    max_amount: 50000,
    networks: []
  };

  const NETWORK_NAMES = { mtn: 'MTN', airtel: 'Airtel', glo: 'Glo', '9mobile': '9mobile' };

  // ════════════════════════════════════════════════
  // STATE
  // ════════════════════════════════════════════════

  let currentStep     = 1;
  let selectedNetwork = '';
  let sessionData     = null; // { session_id, client_id, phone, network, expires_at }
  let resendInterval  = null;
  let sessionInterval = null;

  // ════════════════════════════════════════════════
  // HELPERS
  // ════════════════════════════════════════════════

  function money(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  function normalizePhone(raw) {
    let d = String(raw || '').replace(/\D+/g, '');
    if (d.startsWith('234') && d.length > 10) d = '0' + d.slice(3);
    if (d.length === 10 && !d.startsWith('0')) d = '0' + d;
    return d.slice(0, 11);
  }

  function setLoading(btn, loading, text = 'Processing...') {
    if (!btn) return;
    if (loading) {
      btn.dataset.origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
    } else {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.origHtml || btn.innerHTML;
    }
  }

  function getOtpValue() {
    return Array.from(otpInputs).map(i => i.value).join('');
  }

  function clearOtp() {
    otpInputs.forEach(i => { i.value = ''; i.classList.remove('filled'); });
    if (otpInputs[0]) otpInputs[0].focus();
  }

  function calcCharges(amount) {
    const pct = CONFIG.charge_percent;
    const percentCharge = Number((amount * pct / 100).toFixed(2));
    const flatFee = amount < CONFIG.flat_fee_threshold ? CONFIG.flat_fee : 0;
    const total = Number((percentCharge + flatFee).toFixed(2));
    const payout = Math.max(0, Number((amount - total).toFixed(2)));
    return { pct, percentCharge, flatFee, total, payout };
  }

  function formatTimeLeft(expiresAt) {
    const diff = new Date(expiresAt) - Date.now();
    if (diff <= 0) return 'Expired';
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function getNetworkIconClass(n) {
    n = (n || '').toLowerCase();
    if (n.includes('mtn')) return 'mtn';
    if (n.includes('airtel')) return 'airtel';
    if (n.includes('glo')) return 'glo';
    if (n.includes('9mobile') || n.includes('etisalat')) return 'nmobile';
    return 'mtn';
  }

  function formatRelativeTime(d) {
    if (!d) return '';
    const diff = Date.now() - new Date(d);
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'Just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(diff / 3600000);
    if (h < 24) return h + 'h ago';
    const days = Math.floor(diff / 86400000);
    if (days < 7) return days + 'd ago';
    return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  // ════════════════════════════════════════════════
  // TOAST
  // ════════════════════════════════════════════════

  let toastTimer;
  function showToast(type, title, message) {
    if (!toast) return;
    clearTimeout(toastTimer);
    const icons = { success: 'bi-check-circle-fill', error: 'bi-exclamation-circle-fill', warning: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };
    const ic = toast.querySelector('.toast-icon i');
    const tt = toast.querySelector('.toast-title');
    const tm = toast.querySelector('.toast-message');
    toast.className = `toast-notification ${type}`;
    if (ic) ic.className = `bi ${icons[type] || icons.info}`;
    if (tt) tt.textContent = title;
    if (tm) tm.textContent = message;
    setTimeout(() => toast.classList.add('show'), 50);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 5000);
  }
  function hideToast() { toast?.classList.remove('show'); clearTimeout(toastTimer); }
  window.hideToast = hideToast;

  // ════════════════════════════════════════════════
  // STEP NAVIGATION
  // ════════════════════════════════════════════════

  function goToStep(step) {
    currentStep = step;

    // Panels
    Object.values(panels).forEach(p => p?.classList.remove('active'));
    if (panels[step]) panels[step].classList.add('active');

    // Indicators
    stepItems.forEach((item, i) => {
      const s = i + 1;
      item.classList.remove('active', 'done');
      if (s < step) item.classList.add('done');
      else if (s === step) item.classList.add('active');
    });
    stepLines.forEach((line, i) => {
      const s = i + 1;
      line.classList.remove('active', 'done');
      if (s < step) line.classList.add('done');
      else if (s === step) line.classList.add('active');
    });
  }

  // ════════════════════════════════════════════════
  // LOAD CONFIG
  // ════════════════════════════════════════════════

  async function loadConfig() {
    try {
      const resp = await fetch('/api/a2c/config');
      const json = await resp.json();
      if (json.success && json.data) {
        CONFIG=json.data;
      }
    } catch (e) {
    }

    if(CONFIG.charge_percent==null){showToast('error','Rates unavailable','Please reload before converting.');[btnStart,btnTransfer,btnVerifyOtp].forEach(b=>{if(b)b.disabled=true});for(const id of ['badgeChargeText','badgeFeeText']){const node=document.getElementById(id);if(node)node.textContent='Unavailable'}return;}
    const badgeChargeText = document.getElementById('badgeChargeText');
    const badgeFeeText    = document.getElementById('badgeFeeText');
    if (badgeChargeText) badgeChargeText.textContent = `${CONFIG.charge_percent}% Charge`;
    if (badgeFeeText) badgeFeeText.textContent = `₦${CONFIG.flat_fee} fee below ₦${CONFIG.flat_fee_threshold}`;

    if (amountInput) {
      amountInput.min = CONFIG.min_amount;
      amountInput.max = CONFIG.max_amount;
    }
    const hint = document.getElementById('amountHint');
    if (hint) {
      hint.innerHTML = `<i class="bi bi-info-circle"></i> Min ₦${CONFIG.min_amount}. Max ₦${CONFIG.max_amount.toLocaleString()}`;
    }
  }

  // ════════════════════════════════════════════════
  // NETWORK SELECTION
  // ════════════════════════════════════════════════

  networkGrid?.addEventListener('click', (e) => {
    const card = e.target.closest('.network-card');
    if (!card) return;
    document.querySelectorAll('.network-card').forEach(c => c.classList.remove('active'));
    card.classList.add('active');
    selectedNetwork = card.dataset.network;
    validateStep1();
  });

  // ════════════════════════════════════════════════
  // PHONE INPUT
  // ════════════════════════════════════════════════

  phoneInput?.addEventListener('input', (e) => {
    let v = e.target.value.replace(/\D/g, '');
    if (v.startsWith('234') && v.length > 10) v = '0' + v.slice(3);
    e.target.value = v.slice(0, 11);
    validateStep1();
  });

  function validateStep1() {
    const ph = normalizePhone(phoneInput?.value || '');
    const valid = selectedNetwork && ph.length === 11;
    if (btnStart) btnStart.disabled = !valid;
    return valid;
  }

  // ════════════════════════════════════════════════
  // STEP 1 — START (Request OTP)
  // ════════════════════════════════════════════════

  btnStart?.addEventListener('click', async () => {
    if (!validateStep1()) return;

    const phone = normalizePhone(phoneInput.value);
    setLoading(btnStart, true, 'Requesting OTP...');

    try {
      const resp = await fetch('/api/a2c/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ phone, network: selectedNetwork })
      });
      const data = await resp.json();

      if (!data.success) {
        showToast('error', 'Failed', data.msg || 'Could not request OTP');
        return;
      }

      sessionData = {
        session_id: data.session_id,
        client_id: data.client_id,
        phone: data.phone || phone,
        network: data.network || selectedNetwork,
        network_name: data.network_name || NETWORK_NAMES[selectedNetwork],
        otp_verified: data.otp_verified || false,
        expires_at: data.expires_at
      };

      if (data.step === 3 || data.otp_verified) {
        // Skip to step 3 — session cached
        showToast('info', 'Session Active', 'Previous verification still valid!');
        setupStep3();
        goToStep(3);
      } else {
        // Go to OTP step
        showToast('success', 'OTP Sent', data.msg || 'Check your phone for the OTP');
        setupStep2();
        goToStep(2);
      }

    } catch (err) {
      console.error('[A2C] Start error:', err);
      showToast('error', 'Error', 'Network error. Try again.');
    } finally {
      setLoading(btnStart, false);
    }
  });

  // ════════════════════════════════════════════════
  // STEP 2 — OTP
  // ════════════════════════════════════════════════

  function setupStep2() {
    const otpPhone = document.getElementById('otpPhoneDisplay');
    if (otpPhone) otpPhone.textContent = sessionData.phone;
    clearOtp();
    startResendTimer();
  }

  // OTP input handling
  otpInputs.forEach((inp, idx) => {
    inp.addEventListener('input', (e) => {
      const val = e.target.value.replace(/\D/g, '');
      e.target.value = val.slice(0, 1);

      if (val) {
        e.target.classList.add('filled');
        if (idx < otpInputs.length - 1) otpInputs[idx + 1].focus();
      } else {
        e.target.classList.remove('filled');
      }

      validateOtp();
    });

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !inp.value && idx > 0) {
        otpInputs[idx - 1].focus();
        otpInputs[idx - 1].value = '';
        otpInputs[idx - 1].classList.remove('filled');
      }
    });

    inp.addEventListener('paste', (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      pasted.split('').forEach((ch, i) => {
        if (otpInputs[i]) {
          otpInputs[i].value = ch;
          otpInputs[i].classList.add('filled');
        }
      });
      if (otpInputs[Math.min(pasted.length, otpInputs.length - 1)]) {
        otpInputs[Math.min(pasted.length, otpInputs.length - 1)].focus();
      }
      validateOtp();
    });
  });

  function validateOtp() {
    const otp = getOtpValue();
    if (btnVerifyOtp) btnVerifyOtp.disabled = otp.length < 4;
  }

  // Resend timer
  function startResendTimer() {
    let seconds = 60;
    const timerEl = document.getElementById('resendTimer');
    if (resendOtpLink) resendOtpLink.classList.add('disabled');

    clearInterval(resendInterval);
    resendInterval = setInterval(() => {
      seconds--;
      if (timerEl) timerEl.textContent = `Resend in ${seconds}s`;
      if (seconds <= 0) {
        clearInterval(resendInterval);
        if (resendOtpLink) resendOtpLink.classList.remove('disabled');
        if (timerEl) timerEl.textContent = '';
      }
    }, 1000);
  }

  // Resend OTP
  resendOtpLink?.addEventListener('click', async () => {
    if (resendOtpLink.classList.contains('disabled')) return;
    setLoading(btnVerifyOtp, true, 'Resending...');

    try {
      const resp = await fetch('/api/a2c/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          phone: sessionData.phone,
          network: sessionData.network
        })
      });
      const data = await resp.json();

      if (data.success) {
        sessionData.session_id = data.session_id;
        sessionData.client_id = data.client_id;
        showToast('success', 'OTP Resent', 'New OTP sent to your phone');
        clearOtp();
        startResendTimer();
      } else {
        showToast('error', 'Failed', data.msg || 'Could not resend OTP');
      }
    } catch (err) {
      showToast('error', 'Error', 'Network error');
    } finally {
      setLoading(btnVerifyOtp, false);
    }
  });

  // Verify OTP
  btnVerifyOtp?.addEventListener('click', async () => {
    const otp = getOtpValue();
    if (otp.length < 4) return;

    setLoading(btnVerifyOtp, true, 'Verifying...');

    try {
      const resp = await fetch('/api/a2c/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          session_id: sessionData.session_id,
          otp: otp
        })
      });
      const data = await resp.json();

      if (!data.success) {
        showToast('error', 'Invalid OTP', data.msg || 'Check the code and try again');
        clearOtp();
        return;
      }

      sessionData.otp_verified = true;
      showToast('success', 'Verified!', 'OTP verified. Enter amount to convert.');
      setupStep3();
      goToStep(3);

    } catch (err) {
      console.error('[A2C] Verify error:', err);
      showToast('error', 'Error', 'Network error. Try again.');
    } finally {
      setLoading(btnVerifyOtp, false);
    }
  });

  // Back button
  btnBackStep1?.addEventListener('click', () => {
    clearInterval(resendInterval);
    goToStep(1);
  });

  // ════════════════════════════════════════════════
  // STEP 3 — TRANSFER
  // ════════════════════════════════════════════════

  function setupStep3() {
    const sessionPhone = document.getElementById('sessionPhone');
    const sumNetwork   = document.getElementById('sumNetwork');
    const sumPhone     = document.getElementById('sumPhone');

    if (sessionPhone) sessionPhone.textContent = sessionData.phone;
    if (sumNetwork) sumNetwork.textContent = sessionData.network_name || NETWORK_NAMES[sessionData.network] || '--';
    if (sumPhone) sumPhone.textContent = sessionData.phone;

    updateSummary();
    startSessionTimer();
  }

  function startSessionTimer() {
    clearInterval(sessionInterval);
    const timerEl = document.getElementById('sessionTimer');

    sessionInterval = setInterval(() => {
      if (!sessionData?.expires_at) return;
      const left = formatTimeLeft(sessionData.expires_at);
      if (timerEl) timerEl.textContent = left;

      if (left === 'Expired') {
        clearInterval(sessionInterval);
        showToast('warning', 'Session Expired', 'Please start again.');
        resetAll();
      }
    }, 1000);
  }

  function updateSummary() {
    const amt = parseFloat(amountInput?.value) || 0;
    const c   = calcCharges(amt);

    const sumAmount     = document.getElementById('sumAmount');
    const sumChargeLabel = document.getElementById('sumChargeLabel');
    const sumCharge     = document.getElementById('sumCharge');
    const sumFeeRow     = document.getElementById('sumFeeRow');
    const sumFlatFee    = document.getElementById('sumFlatFee');
    const sumPayout     = document.getElementById('sumPayout');

    if (sumAmount)      sumAmount.textContent = money(amt);
    if (sumChargeLabel) sumChargeLabel.textContent = `Charge (${c.pct}%)`;
    if (sumCharge)      sumCharge.textContent = '-' + money(c.percentCharge);
    if (sumFeeRow)      sumFeeRow.style.display = c.flatFee > 0 ? 'flex' : 'none';
    if (sumFlatFee)     sumFlatFee.textContent = '-' + money(c.flatFee);
    if (sumPayout)      sumPayout.textContent = money(c.payout);

    validateStep3();
  }

  function validateStep3() {
    const amt = parseFloat(amountInput?.value) || 0;
    const pin = (pinInput?.value || '').trim();
    const valid = amt >= CONFIG.min_amount && amt <= CONFIG.max_amount && /^\d{4,6}$/.test(pin);
    if (btnTransfer) btnTransfer.disabled = !valid;
    return valid;
  }

  amountInput?.addEventListener('input', () => {
    document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));
    const val = parseInt(amountInput.value);
    document.querySelectorAll('.quick-amount-btn').forEach(b => {
      if (parseInt(b.dataset.amount) === val) b.classList.add('active');
    });
    updateSummary();
  });

  pinInput?.addEventListener('input', validateStep3);

  quickAmounts?.addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-amount-btn');
    if (!btn) return;
    document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    if (amountInput) amountInput.value = btn.dataset.amount;
    updateSummary();
  });

  // Transfer
  btnTransfer?.addEventListener('click', async () => {
    if (!validateStep3()) return;

    const amt = parseFloat(amountInput.value);
    const pin = pinInput.value.trim();
    const charges = calcCharges(amt);

    // Confirm
    const confirmed = await Atlas.confirm(
      `Convert ₦${amt.toLocaleString()} airtime?\n\n` +
      `Charge: ${charges.pct}% = ₦${charges.percentCharge}\n` +
      (charges.flatFee > 0 ? `Flat fee: ₦${charges.flatFee}\n` : '') +
      `You receive: ₦${charges.payout.toLocaleString()}\n\n` +
      `Phone: ${sessionData.phone}\nNetwork: ${sessionData.network_name || sessionData.network}`
    );
    if (!confirmed) return;

    setLoading(btnTransfer, true, 'Converting...');

    try {
      const resp = await Atlas.checkout('/api/a2c/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          session_id: sessionData.session_id,
          quoted:{web_convert:CONFIG.charge_percent,web_limit:CONFIG.flat_fee_threshold,web_flat:CONFIG.flat_fee},pin: pin,
          amount: amt,
        })
      });
      const data = await resp.json();

      if(resp.status===202||resp.status>=500||/pending|processing/i.test(data.status)){resetAll();await loadRecent();return Atlas.result('Check conversion history',data.msg||'Transfer not confirmed. Do not send again.','warning');}
      if(resp.ok&&data.success===true&&data.data?.status!=='success'){resetAll();return Atlas.payment();}
      if (!resp.ok || data.success!==true) {
        showToast('error', 'Failed', data.msg || 'Transfer failed');
        return;
      }

      // Success!
      showToast('success', 'Success!', data.msg || `₦${charges.payout} credited to your wallet!`);

      resetAll();
      // Clear PIN
      if (pinInput) pinInput.value = '';
      if (amountInput) amountInput.value = '';
      document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));
      updateSummary();

      // Refresh wallet
      if (window.App?.loadHeader) await window.App.loadHeader();
      else if (typeof Common !== 'undefined') await Common.loadDashboardPieces?.();

      // Reload recent
      await loadRecent();

    } catch (err) {
      Atlas.payment();
    } finally {
      setLoading(btnTransfer, false);
    }
  });

  // New session
  btnNewSession?.addEventListener('click', () => {
    resetAll();
  });

  // ════════════════════════════════════════════════
  // RESET
  // ════════════════════════════════════════════════

  function resetAll() {
    sessionData = null;
    selectedNetwork = '';
    currentStep = 1;

    if (phoneInput) phoneInput.value = '';
    if (amountInput) amountInput.value = '';
    if (pinInput) pinInput.value = '';

    document.querySelectorAll('.network-card').forEach(c => c.classList.remove('active'));
    document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));

    clearOtp();
    clearInterval(resendInterval);
    clearInterval(sessionInterval);

    if (btnStart) btnStart.disabled = true;

    goToStep(1);
  }

  // ════════════════════════════════════════════════
  // RECENT TRANSACTIONS
  // ════════════════════════════════════════════════

  async function loadRecent() {
    if (!recentBox) return;
    try {
      const resp = await fetch('/api/a2c/recent?limit=5', { credentials: 'include' });
      const data = await resp.json();

      if (!data.data || data.data.length === 0) {
        recentBox.innerHTML = `
          <div class="empty-tx">
            <i class="bi bi-inbox"></i>
            <h6>No conversions yet</h6>
            <p>Your A2C history will appear here</p>
          </div>`;
        return;
      }

      recentBox.innerHTML = data.data.map(tx => {
        const net = getNetworkIconClass(tx.network_name);
        const statusClass = tx.status === 'success' ? 'success' : tx.status === 'failed' ? 'failed' : 'pending';
        const statusIcon = statusClass === 'success' ? 'check' : statusClass === 'failed' ? 'x' : 'clock';

        return `
          <div class="tx-item">
            <div class="tx-icon ${net}"><i class="bi bi-arrow-left-right"></i></div>
            <div class="tx-details">
              <div class="tx-title">${String(tx.phone_number||tx.request_id||'--').replace(/[^0-9a-zA-Z_.:-]/g,'')}</div>
              <div class="tx-meta">
                <span>${NETWORK_NAMES[tx.network_name] || tx.network_name || '--'}</span>
                <span>•</span>
                <span>${formatRelativeTime(tx.created_at)}</span>
              </div>
            </div>
            <div class="tx-right">
              <div class="tx-amount">${statusClass==='success'?'+':''}${money(tx.payout_amount)}</div>
              <div class="tx-charged">From ₦${Number(tx.amount || 0).toLocaleString()}</div>
              <div class="tx-status ${statusClass}">
                <i class="bi bi-${statusIcon}"></i> ${IAState.label(tx.status)}
              </div>
            </div>
          </div>`;
      }).join('');

    } catch (err) {
      console.error('[A2C] Recent error:', err);
      recentBox.innerHTML = `
        <div class="empty-tx">
          <i class="bi bi-exclamation-triangle"></i>
          <h6>Failed to load</h6>
          <p>Could not load history</p>
        </div>`;
    }
  }

  // ════════════════════════════════════════════════
  // GREETING
  // ════════════════════════════════════════════════

  function setGreeting() {
    const h = new Date().getHours();
    const g = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const el = document.getElementById('greetingText');
    if (el) el.textContent = g + '!';
  }

  // ════════════════════════════════════════════════
  // INIT
  // ════════════════════════════════════════════════

  setGreeting();
  await loadConfig();
  await loadRecent();
  goToStep(1);

  if (window.App?.loadHeader) window.App.loadHeader();

  console.log('[A2C] Page initialized!');
});
