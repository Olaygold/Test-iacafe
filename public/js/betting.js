
document.addEventListener('DOMContentLoaded', () => {
  // Greeting
  (function greet() {
    const h = new Date().getHours();
    const el = document.getElementById('greetingText');
    if (el) el.textContent = (h < 12 ? 'Good morning!' : h < 17 ? 'Good afternoon!' : 'Good evening!');
  })();

  const SERVICE_FEE = 10;
  const FINAL_STATUSES = ['success', 'failed', 'refunded'];

  // Elements
  const providerEl = document.getElementById('provider');
  const customerEl = document.getElementById('customerID');
  const amountEl = document.getElementById('amount');
  const feeEl = document.getElementById('serviceFee');
  const totalEl = document.getElementById('totalAmount');
  const verifyBtn = document.getElementById('verifyBtn');
  const formError = document.getElementById('formError');

  const confirmModal = document.getElementById('confirmModal');
  const confirmCustomer = document.getElementById('confirmCustomer');
  const confirmProvider = document.getElementById('confirmProvider');
  const confirmAmount = document.getElementById('confirmAmount');
  const cancelConfirmBtn = document.getElementById('cancelConfirmBtn');
  const proceedPinBtn = document.getElementById('proceedPinBtn');

  const pinModal = document.getElementById('pinModal');
  const pinInput = document.getElementById('pinInput');
  const pinError = document.getElementById('pinError');
  const setPinBtn = document.getElementById('setPinBtn');
  const cancelPinBtn = document.getElementById('cancelPinBtn');

  const processingModal = document.getElementById('processingModal');
  const processingNote = document.getElementById('processingNote');

  const statusToast = document.getElementById('statusToast');

  // Helpers
  const ngn = n => Number(n || 0).toLocaleString();
  function openModal(node) { node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node) { node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }
  function lockButton(btn, text){
    if (!btn) return;
    btn.disabled = true;
    btn.dataset.prev = btn.innerHTML;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text || 'Processing...'}`;
  }
  function unlockButton(btn){
    if (!btn) return;
    btn.disabled = false;
    if (btn.dataset.prev) { btn.innerHTML = btn.dataset.prev; delete btn.dataset.prev; }
  }
  function disableControls(disabled){
    [providerEl, customerEl, amountEl, verifyBtn, setPinBtn, proceedPinBtn].forEach(el => el && (el.disabled = disabled));
  }
  function toast(status, msg){
    CafeUI.notify(msg ?? '', status);
  }

  // Totals
  feeEl.textContent = SERVICE_FEE.toLocaleString();
  amountEl.addEventListener('input', () => {
    const amount = Number(amountEl.value) || 0;
    totalEl.textContent = (amount + SERVICE_FEE).toLocaleString();
  });

  // Recent + header
  async function loadDashboard() {
    try {
      const res = await fetch('/api/dashboard');
      const data = await res.json();
      if (!data.success) throw new Error('dash fail');

      // Header and drawer
      document.getElementById('userNameHeader').textContent = data.user.full_name;
      document.getElementById('walletHeader').textContent = '₦' + Number(data.user.balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const nameD = document.getElementById('userNameDrawer'); if (nameD) nameD.textContent = data.user.full_name;
      const emailD = document.getElementById('userEmailDrawer'); if (emailD) emailD.textContent = data.user.email;
      const uidD = document.getElementById('userUIDDrawer'); if (uidD) uidD.textContent = data.user.uid;
      const walD = document.getElementById('walletBalanceDrawer'); if (walD) walD.textContent = '₦' + Number(data.user.balance).toLocaleString();

      // Recent betting list
      const txRes = await fetch('/betting/recent');
      const txData = await txRes.json();
      const recent = document.getElementById('recentTx');
      recent.innerHTML = '';
      if (txData.success && Array.isArray(txData.transactions) && txData.transactions.length) {
        txData.transactions.forEach(tx => {
          const statusClass = tx.status === 'success' ? 'status-success' :
                              tx.status === 'pending' ? 'status-pending' :
                              tx.status === 'refunded' ? 'status-refunded' : 'status-failed';
          const el = document.createElement('div');
          el.className = 'tx-item mb-2';
          el.innerHTML = `
            <div class="d-flex justify-content-between align-items-start">
              <div>
                <div class="fw-semibold">${tx.customer_name || tx.customer_id || 'Customer'} • ${tx.service_id}</div>
                <div class="small opacity-75">${new Date(tx.created_at).toLocaleString()}</div>
                <div class="small">Req: <code>${tx.request_id}</code></div>
              </div>
              <div class="text-end">
                <div class="fw-bold">₦${Number(tx.amount).toLocaleString()}</div>
                <span class="status-pill ${statusClass}">${tx.status}</span>
              </div>
            </div>
          `;
          recent.appendChild(el);
        });
      } else {
        recent.innerHTML = '<div class="text-center py-3 text-muted">No recent transactions</div>';
      }
    } catch (e) {
      console.warn('dashboard load err', e);
    }
  }
  loadDashboard();

  // Single-flight lock with resume
  let inflightRequestId = localStorage.getItem('betting:inflight') || null;

  async function fetchStatus(requestId) {
    try {
      const r = await fetch(`/betting/status?request_id=${encodeURIComponent(requestId)}`);
      const d = await r.json();
      if (r.ok && d?.success && d.status) return d.status;
    } catch {}
    // fallback to recent
    try {
      const r2 = await fetch('/betting/recent');
      const d2 = await r2.json();
      if (d2?.success) {
        const tx = (d2.transactions || []).find(t => t.request_id === requestId);
        return tx?.status || null;
      }
    } catch {}
    return null;
  }

  async function pollUntilDone(requestId, onTick) {
    const intervalMs = 3000;
    const maxAttempts = 60;
    for (let i = 0; i < maxAttempts; i++) {
      const status = await fetchStatus(requestId);
      if (status && FINAL_STATUSES.includes(status)) return status;
      typeof onTick === 'function' && onTick(i);
      await new Promise(r => setTimeout(r, intervalMs));
    }
    return 'pending';
  }

  function setFundingLock(requestId) {
    inflightRequestId = requestId;
    localStorage.setItem('betting:inflight', requestId);
    disableControls(true);
  }
  function clearFundingLock() {
    inflightRequestId = null;
    localStorage.removeItem('betting:inflight');
    disableControls(false);
    unlockButton(verifyBtn);
    unlockButton(setPinBtn);
  }

  // Resume if needed
  (async function resume() {
    if (!inflightRequestId) return;
    openModal(processingModal);
    processingNote.textContent = 'Resuming your last transaction...';
    const final = await pollUntilDone(inflightRequestId, (i) => {
      processingNote.textContent = `Processing... (${i + 1})`;
    });
    closeModal(processingModal);
    clearFundingLock();
    await loadDashboard();
    toast(final);
  })();

  // Verify
  verifyBtn.addEventListener('click', async () => {
    if (inflightRequestId) return;
    const provider = providerEl.value;
    const customerID = customerEl.value.trim();
    const amount = Number(amountEl.value);

    if (!provider || !customerID || !amount || amount < 100) {
      formError.textContent = 'Select provider, enter Customer ID, and valid amount (min ₦100).';
      return;
    }
    formError.textContent = '';

    try {
      lockButton(verifyBtn, 'Verifying...');
      const res = await fetch('/betting/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: customerID, service_id: provider })
      });
      const data = await res.json();
      if (!data.success) {
        formError.textContent = data.msg || 'Verification failed';
        return;
      }
      const customerName = data.customer?.customer_name || customerID;
      confirmCustomer.textContent = customerName;
      confirmProvider.textContent = provider;
      confirmAmount.textContent = ngn(amount);
      openModal(confirmModal);
    } catch (e) {
      formError.textContent = 'Verification error. Try again.';
    } finally {
      unlockButton(verifyBtn);
    }
  });

  // Confirm modal actions
  cancelConfirmBtn.addEventListener('click', () => closeModal(confirmModal));
  proceedPinBtn.addEventListener('click', () => {
    closeModal(confirmModal);
    pinError.textContent = '';
    pinInput.value = '';
    openModal(pinModal);
    pinInput.focus();
  });

  // PIN modal actions
  cancelPinBtn.addEventListener('click', () => closeModal(pinModal));

  setPinBtn.addEventListener('click', async () => {
    if (inflightRequestId) return;
    const pin = pinInput.value.trim();
    const provider = providerEl.value;
    const customerID = customerEl.value.trim();
    const amount = Number(amountEl.value);

    if (!/^\d{4}$/.test(pin)) {
      pinError.textContent = 'Enter a valid 4-digit PIN.';
      return;
    }
    pinError.textContent = '';

    try {
      lockButton(setPinBtn, 'Funding...');
      disableControls(true);
      closeModal(pinModal);
      openModal(processingModal);
      processingNote.textContent = 'Contacting provider...';

      const res = await fetch('/betting/fund', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: customerID, service_id: provider, amount, pin })
      });
      const data = await res.json();

      const trx = data?.trx || {};
      const reqId = trx.request_id;
      const status = trx.status || (data.success ? 'success' : 'failed');
      const msg = data.msg;

      if (reqId) setFundingLock(reqId);

      if (FINAL_STATUSES.includes(status)) {
        closeModal(processingModal);
        clearFundingLock();
        await loadDashboard();
        toast(status, msg);
        return;
      }

      // Pending -> poll
      if (status === 'pending' && reqId) {
        const final = await pollUntilDone(reqId, (i) => {
          processingNote.textContent = `Processing... (${i + 1})`;
        });
        closeModal(processingModal);
        clearFundingLock();
        await loadDashboard();
        toast(final);
      } else {
        // Unknown state
        closeModal(processingModal);
        clearFundingLock();
        toast('pending', 'We will update your transactions soon.');
      }
    } catch (e) {
      closeModal(processingModal);
      clearFundingLock();
      pinError.textContent = 'Server error. Try again.';
    }
  });

  // Close modals on overlay click
  [confirmModal, pinModal, processingModal].forEach(mod => {
    mod.addEventListener('click', (e) => {
      if (e.target === mod) closeModal(mod);
    });
  });

  // Copy UID in drawer
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      try {
        const uidText = document.getElementById('userUIDDrawer')?.textContent || '';
        await navigator.clipboard.writeText(uidText);
        toast('success', 'UID copied');
      } catch {}
    }
  });
});
