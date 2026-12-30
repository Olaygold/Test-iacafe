
document.addEventListener('DOMContentLoaded', async () => {

  // ========================================
  // INITIALIZATION
  // ========================================

  if (typeof Common !== 'undefined') {
    Common.greet();
    await Common.loadOffcanvas();
    await Common.loadDashboardPieces();
  }

  // ========================================
  // ELEMENT REFERENCES
  // ========================================

  const alertBox = document.getElementById('alertBox');
  const networkGrid = document.getElementById('networkGrid');
  const phoneInput = document.getElementById('phone');
  const amountInput = document.getElementById('amount');
  const buyBtn = document.getElementById('buyBtn');
  const contactBtn = document.getElementById('contactBtn');
  const quickAmountsContainer = document.getElementById('quickAmounts');

  // Summary elements
  const summaryNetwork = document.getElementById('summaryNetwork');
  const summaryPhone = document.getElementById('summaryPhone');
  const summaryAmount = document.getElementById('summaryAmount');
  const summaryDiscount = document.getElementById('summaryDiscount');
  const summaryDiscountLabel = document.getElementById('summaryDiscountLabel');
  const summaryTotal = document.getElementById('summaryTotal');

  // Hero badge
  const heroBadgeText = document.getElementById('heroBadgeText');

  // Amount hint
  const amountHintText = document.getElementById('amountHintText');

  // Network min tags
  const tagMtn = document.getElementById('tagMtn');
  const tagAirtel = document.getElementById('tagAirtel');
  const tagGlo = document.getElementById('tagGlo');
  const tag9mobile = document.getElementById('tag9mobile');

  // Confirm modal discount label
  const confirmDiscountLabel = document.getElementById('confirmDiscountLabel');

  // Recent transactions
  const recentBox = document.getElementById('recentTx');

  // Toast elements
  const toast = document.getElementById('toastNotification');

  // Modal elements
  const confirmModal = document.getElementById('confirmModal');
  const processingModal = document.getElementById('processingModal');
  const successModal = document.getElementById('successModal');

  // ========================================
  // CONFIG — fetched from server
  // ========================================

  let quotedRate=null, DISCOUNT=0, DISCOUNT_LABEL='—';
  let MAX_AMOUNT = 50000;
  let MIN_BY_NETWORK = {
    mtn: 10,
    airtel: 50,
    glo: 50,
    '9mobile': 50
  };

  const NETWORK_NAMES = {
    mtn: 'MTN',
    airtel: 'Airtel',
    glo: 'Glo',
    '9mobile': '9mobile'
  };

  // ========================================
  // FETCH CONFIG FROM SERVER
  // ========================================

  async function loadConfig() {
    try {
      const resp = await fetch('/api/v2/airtime/config', { credentials: 'include' });
      const json = await resp.json();

      if (json.code === 'success' && json.data) {
        const cfg = json.data;

        if(cfg.available===false){if(heroBadgeText)heroBadgeText.textContent='Airtime purchases are unavailable. You can still check History.';if(buyBtn)buyBtn.disabled=true;return;}
        quotedRate=cfg.discount_percent;
        DISCOUNT = cfg.discount_percent / 100;         // e.g. 2.5 -> 0.025
        DISCOUNT_LABEL = cfg.discount_label || `${cfg.discount_percent}%`;
        MAX_AMOUNT = cfg.max_amount || 50000;

        // Update min amounts
        if (cfg.min_amounts) {
          MIN_BY_NETWORK = cfg.min_amounts;
        }

        console.log(`[Config] Provider: ${cfg.active_provider} | Discount: ${DISCOUNT_LABEL}`);
      }
    } catch (err) {
    }

    if(quotedRate===null){if(heroBadgeText)heroBadgeText.textContent='Pricing unavailable. Please reload.';if(buyBtn)buyBtn.disabled=true;return;}
    applyConfigToUI();
  }

  function applyConfigToUI() {
    // Hero badge
    if (heroBadgeText) {
      heroBadgeText.textContent = `${DISCOUNT_LABEL} Discount Applied Automatically`;
    }

    // Network min tags
    if (tagMtn) tagMtn.textContent = `Min ₦${MIN_BY_NETWORK.mtn}`;
    if (tagAirtel) tagAirtel.textContent = `Min ₦${MIN_BY_NETWORK.airtel}`;
    if (tagGlo) tagGlo.textContent = `Min ₦${MIN_BY_NETWORK.glo}`;
    if (tag9mobile) tag9mobile.textContent = `Min ₦${MIN_BY_NETWORK['9mobile']}`;

    // Amount input min
    if (amountInput) {
      const globalMin = Math.min(...Object.values(MIN_BY_NETWORK));
      amountInput.min = globalMin;
    }

    // Amount hint
    if (amountHintText) {
      const globalMin = Math.min(...Object.values(MIN_BY_NETWORK));
      amountHintText.textContent = `Min ₦${globalMin}. Max ₦${MAX_AMOUNT.toLocaleString()}`;
    }

    // Summary discount label
    if (summaryDiscountLabel) {
      summaryDiscountLabel.textContent = `Discount (${DISCOUNT_LABEL})`;
    }

    // Confirm modal discount label
    if (confirmDiscountLabel) {
      confirmDiscountLabel.textContent = `Discount (${DISCOUNT_LABEL})`;
    }

    // Update summary with new discount
    updateSummary();
  }

  // ========================================
  // STATE
  // ========================================

  let selectedNetwork = '';
  let purchaseData = {};

  // ========================================
  // UTILITY FUNCTIONS
  // ========================================

  function money(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function generateRequestId(uid) {
    return 'req_'+crypto.randomUUID();
  }

  function normalizePhone(raw) {
    let digits = String(raw || '').replace(/\D+/g, '');

    if (digits.startsWith('+234')) {
      digits = '0' + digits.slice(4);
    } else if (digits.startsWith('234') && digits.length > 10) {
      digits = '0' + digits.slice(3);
    } else if (digits.length === 10 && !digits.startsWith('0')) {
      digits = '0' + digits;
    }

    return digits.slice(0, 11);
  }

  function formatRelativeTime(dateStr) {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const diff = now - date;
    const mins = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  const getStatusClass=IAState.tone;
  function getNetworkIconClass(network) {
    const n = (network || '').toLowerCase();
    if (n.includes('mtn')) return 'mtn';
    if (n.includes('airtel')) return 'airtel';
    if (n.includes('glo')) return 'glo';
    if (n.includes('9mobile') || n.includes('etisalat')) return 'nmobile';
    return 'mtn';
  }

  // ========================================
  // TOAST NOTIFICATION SYSTEM
  // ========================================

  let toastTimeout;

  function showToast(type, title, message) {
    if (!toast) return;

    if (toastTimeout) clearTimeout(toastTimeout);

    const icons = {
      success: 'bi-check-circle-fill',
      error: 'bi-exclamation-circle-fill',
      warning: 'bi-exclamation-triangle-fill',
      info: 'bi-info-circle-fill'
    };

    const toastIcon = toast.querySelector('.toast-icon i');
    const toastTitle = toast.querySelector('.toast-title');
    const toastMessage = toast.querySelector('.toast-message');

    toast.className = `toast-notification ${type}`;
    if (toastIcon) toastIcon.className = `bi ${icons[type] || icons.info}`;
    if (toastTitle) toastTitle.textContent = title;
    if (toastMessage) toastMessage.textContent = message;

    setTimeout(() => toast.classList.add('show'), 50);

    toastTimeout = setTimeout(() => hideToast(), 5000);
  }

  function hideToast() {
    if (!toast) return;
    toast.classList.remove('show');
    if (toastTimeout) clearTimeout(toastTimeout);
  }

  window.hideToast = hideToast;

  // ========================================
  // MODAL FUNCTIONS
  // ========================================

  function openModal(modal) {
    if (!modal) {
      console.error('Modal not found!');
      return;
    }
    modal.style.display = 'flex';
    setTimeout(() => {
      modal.classList.add('open');
    }, 10);
    document.body.style.overflow = 'hidden';
  }

  function closeModal(modal) {
    if (!modal) return;
    modal.classList.remove('open');
    setTimeout(() => {
      modal.style.display = 'none';
      const anyOpen = document.querySelector('.modal-overlay.open');
      if (!anyOpen) {
        document.body.style.overflow = '';
      }
    }, 300);
  }

  function closeAllModals() {
    document.querySelectorAll('.modal-overlay').forEach(m => {
      m.classList.remove('open');
      m.style.display = 'none';
    });
    document.body.style.overflow = '';
  }

  // ========================================
  // SUMMARY UPDATE
  // ========================================

  function updateSummary() {
    if (summaryNetwork) summaryNetwork.textContent = NETWORK_NAMES[selectedNetwork] || '--';

    const phone = phoneInput ? phoneInput.value.trim() : '';
    if (summaryPhone) summaryPhone.textContent = phone || '--';

    const amount = parseFloat(amountInput?.value) || 0;
    const discount = Math.round(amount * quotedRate)/100;
    const total = Math.max(0, amount - discount);

    if (summaryAmount) summaryAmount.textContent = money(amount);
    if (summaryDiscount) summaryDiscount.textContent = '-' + money(discount);
    if (summaryTotal) summaryTotal.textContent = money(total);

    // Update discount label dynamically
    if (summaryDiscountLabel) {
      summaryDiscountLabel.textContent = `Discount (${DISCOUNT_LABEL})`;
    }

    validateForm();
  }

  function validateForm() {
    const phone = normalizePhone(phoneInput?.value || '');
    const amount = parseFloat(amountInput?.value) || 0;
    const minAmount = MIN_BY_NETWORK[selectedNetwork] || Math.min(...Object.values(MIN_BY_NETWORK));

    const isValid =
      selectedNetwork !== '' &&
      phone.length === 11 &&
      amount >= minAmount &&
      amount <= MAX_AMOUNT;

    if (buyBtn) buyBtn.disabled = quotedRate===null || !isValid;
    return isValid;
  }

  // ========================================
  // NETWORK SELECTION
  // ========================================

  if (networkGrid) {
    networkGrid.addEventListener('click', (e) => {
      const card = e.target.closest('.network-card');
      if (!card) return;

      document.querySelectorAll('.network-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      selectedNetwork = card.dataset.network;

      if (amountInput) {
        const min = MIN_BY_NETWORK[selectedNetwork] || 50;
        amountInput.min = min;
      }

      // Update amount hint for selected network
      if (amountHintText) {
        const min = MIN_BY_NETWORK[selectedNetwork] || 50;
        amountHintText.textContent = `Min ₦${min} (${NETWORK_NAMES[selectedNetwork]}). Max ₦${MAX_AMOUNT.toLocaleString()}`;
      }

      updateSummary();
    });
  }

  // ========================================
  // PHONE INPUT
  // ========================================

  if (phoneInput) {
    phoneInput.addEventListener('input', (e) => {
      let value = e.target.value.replace(/\D/g, '');
      if (value.startsWith('234') && value.length > 10) {
        value = '0' + value.slice(3);
      }
      value = value.slice(0, 11);
      e.target.value = value;
      updateSummary();
    });

    phoneInput.addEventListener('blur', () => {
      phoneInput.value = normalizePhone(phoneInput.value);
      updateSummary();
    });
  }

  // ========================================
  // AMOUNT INPUT
  // ========================================

  if (amountInput) {
    amountInput.addEventListener('input', () => {
      document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));

      const val = parseInt(amountInput.value);
      document.querySelectorAll('.quick-amount-btn').forEach(b => {
        if (parseInt(b.dataset.amount) === val) {
          b.classList.add('active');
        }
      });

      updateSummary();
    });
  }

  // ========================================
  // QUICK AMOUNT BUTTONS
  // ========================================

  if (quickAmountsContainer) {
    quickAmountsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.quick-amount-btn');
      if (!btn) return;

      document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (amountInput) amountInput.value = btn.dataset.amount;
      updateSummary();
    });
  }

  // ========================================
  // CONTACT PICKER
  // ========================================

  if (contactBtn) {
    contactBtn.addEventListener('click', async () => {
      if ('contacts' in navigator && 'ContactsManager' in window) {
        try {
          const contacts = await navigator.contacts.select(['tel'], { multiple: false });

          if (contacts.length > 0 && contacts[0].tel && contacts[0].tel.length > 0) {
            const phone = normalizePhone(contacts[0].tel[0]);
            if (phoneInput) phoneInput.value = phone;
            updateSummary();
            showToast('success', 'Contact Selected', 'Phone number added!');
          }
        } catch (err) {
          if (err.name !== 'AbortError') {
            console.error('Contact picker error:', err);
          }
        }
      } else {
        showToast('info', 'Not Supported', 'Please enter number manually.');
      }
    });
  }

  // ========================================
  // BUY BUTTON - OPEN CONFIRM MODAL
  // ========================================

  if (buyBtn) {
    buyBtn.addEventListener('click', () => {
      console.log('Buy button clicked!');

      if (!validateForm()) {
        if (!selectedNetwork) {
          showToast('error', 'Network Required', 'Please select a network.');
          return;
        }

        const phone = normalizePhone(phoneInput?.value || '');
        if (phone.length !== 11) {
          showToast('error', 'Invalid Phone', 'Enter a valid 11-digit number.');
          return;
        }

        const amount = parseFloat(amountInput?.value) || 0;
        const minAmount = MIN_BY_NETWORK[selectedNetwork] || 50;

        if (amount < minAmount) {
          showToast('error', 'Amount Too Low', `Minimum is ₦${minAmount}.`);
          return;
        }

        if (amount > MAX_AMOUNT) {
          showToast('error', 'Amount Too High', `Maximum is ₦${MAX_AMOUNT.toLocaleString()}.`);
          return;
        }
        return;
      }

      // Prepare purchase data
      const phone = normalizePhone(phoneInput.value);
      const amount = Math.round(parseFloat(amountInput.value) * 100) / 100;
      const discount = Math.round(amount * quotedRate)/100;
      const total = amount - discount;

      if(!Number.isSafeInteger(amount))return showToast('error','Amount','Use a whole naira amount.');
      purchaseData = { network: selectedNetwork, phone, amount, discount, total };

      // Populate confirm modal
      const confirmNetwork = document.getElementById('confirmNetwork');
      const confirmPhone = document.getElementById('confirmPhone');
      const confirmAmount = document.getElementById('confirmAmount');
      const confirmDiscount = document.getElementById('confirmDiscount');
      const confirmTotal = document.getElementById('confirmTotal');
      const confirmError = document.getElementById('confirmError');

      if (confirmNetwork) confirmNetwork.textContent = NETWORK_NAMES[selectedNetwork];
      if (confirmPhone) confirmPhone.textContent = phone;
      if (confirmAmount) confirmAmount.textContent = money(amount);
      if (confirmDiscount) confirmDiscount.textContent = '-' + money(discount);
      if (confirmTotal) confirmTotal.textContent = money(total);
      if (confirmDiscountLabel) confirmDiscountLabel.textContent = `Discount (${DISCOUNT_LABEL})`;
      if (confirmError) confirmError.classList.remove('show');

      console.log('Opening confirm modal...');
      openModal(confirmModal);
    });
  }

  // ========================================
  // CONFIRM MODAL - CANCEL BUTTON
  // ========================================

  const cancelBtn = document.getElementById('cancelConfirmBtn');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      console.log('Cancel clicked');
      closeModal(confirmModal);
    });
  }

  if (confirmModal) {
    confirmModal.addEventListener('click', (e) => {
      if (e.target === confirmModal) {
        closeModal(confirmModal);
      }
    });
  }

  // ========================================
  // CONFIRM MODAL - CONFIRM & PAY BUTTON
  // ========================================

  const confirmPayBtn = document.getElementById('confirmPayBtn');
  if (confirmPayBtn) {
    confirmPayBtn.addEventListener('click', async () => {
      const input=document.getElementById('airtimePin'),pin=input.value;
      if(!/^\d{4}$/.test(pin)){input.focus();showToast('error','Enter your four-digit PIN','');return;}input.value='';

      confirmPayBtn.disabled = true;
      const originalHTML = confirmPayBtn.innerHTML;
      confirmPayBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Processing...';

      closeModal(confirmModal);

      openModal(processingModal);

      try {
        const uid = (document.getElementById('userUIDDrawer')?.textContent || 'anon').slice(0, 12);
        const request_id = purchaseData.reference ||= generateRequestId(uid);

        const response = await Atlas.checkout('/api/v2/airtime', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            request_id, pin,quoted_rate:quotedRate,
            phone: purchaseData.phone,
            service_id: purchaseData.network,
            amount: purchaseData.amount
          })
        });

        const data = await response.json();

        closeModal(processingModal);

        if(data.code==='refunded'){Atlas.payment(response,data);resetForm();await loadRecentTransactions();return;}
        if(data.code==='provider_unavailable'||data.error?.code==='service_unavailable'){showToast('error','Unavailable',data.message);return;}
        if(response.status===202||response.status>=500||data.code==='pending'||data.code==='duplicate_request_id'){Atlas.payment(response,{...data,request_id});resetForm();await loadRecentTransactions();return;}
        if(response.ok && data.code==='success'){
          const successMessage = document.getElementById('successMessage');
          const successNetwork = document.getElementById('successNetwork');
          const successPhone = document.getElementById('successPhone');
          const successAmount = document.getElementById('successAmount');
          const successRef = document.getElementById('successRef');

          if (successMessage) successMessage.textContent = data.message || 'Airtime delivered!';
          if (successNetwork) successNetwork.textContent = NETWORK_NAMES[purchaseData.network];
          if (successPhone) successPhone.textContent = purchaseData.phone;
          if (successAmount) successAmount.textContent = money(purchaseData.amount);
          if (successRef) successRef.textContent = data.reference || request_id;

          setTimeout(() => {
            openModal(successModal);
          }, 350);

          showToast('success', 'Success!', 'Airtime delivered!');
          resetForm();

          if (window.App?.loadHeader) {
            await window.App.loadHeader();
          } else if (typeof Common !== 'undefined' && Common.loadDashboardPieces) {
            await Common.loadDashboardPieces();
          }

          await loadRecentTransactions();

        } else {
          showToast('error', 'Failed', data.message || 'Purchase failed.');

          setTimeout(() => {
            const confirmError = document.getElementById('confirmError');
            const confirmErrorText = document.getElementById('confirmErrorText');
            if (confirmErrorText) confirmErrorText.textContent = data.message || 'Transaction failed.';
            if (confirmError) confirmError.classList.add('show');
            openModal(confirmModal);
          }, 350);
        }

      } catch (err) {
        console.error('Purchase error:', err);
        closeModal(processingModal);
        showToast('error','Outcome unknown','Check Transactions before trying again.'); resetForm();

      } finally {
        confirmPayBtn.disabled = false;
        confirmPayBtn.innerHTML = originalHTML;
      }
    });
  }

  // ========================================
  // SUCCESS MODAL - DONE BUTTON
  // ========================================

  const closeSuccessBtn = document.getElementById('closeSuccessBtn');
  if (closeSuccessBtn) {
    closeSuccessBtn.addEventListener('click', () => {
      closeModal(successModal);
    });
  }

  if (successModal) {
    successModal.addEventListener('click', (e) => {
      if (e.target === successModal) {
        closeModal(successModal);
      }
    });
  }

  // ========================================
  // RESET FORM
  // ========================================

  function resetForm() {
    if (phoneInput) phoneInput.value = '';
    if (amountInput) amountInput.value = '';
    selectedNetwork = '';
    document.querySelectorAll('.network-card').forEach(c => c.classList.remove('active'));
    document.querySelectorAll('.quick-amount-btn').forEach(b => b.classList.remove('active'));
    updateSummary();
  }

  // ========================================
  // RECENT TRANSACTIONS
  // ========================================

  async function loadRecentTransactions() {
    if (!recentBox) return;

    try {
      const response = await fetch('/api/v2/airtime/recent?limit=5', { credentials: 'include' });
      const data = await response.json();

      if (!data.data || data.data.length === 0) {
        recentBox.innerHTML = `
          <div class="empty-tx">
            <i class="bi bi-inbox"></i>
            <h6>No purchases yet</h6>
            <p>Your history will appear here</p>
          </div>
        `;
        return;
      }

      recentBox.innerHTML = data.data.map(tx => {
        const network = (tx.service_id || '').toLowerCase();
        const iconClass = getNetworkIconClass(network);
        const statusClass = getStatusClass(tx.status);
        const statusIcon = statusClass === 'success' ? 'check' : statusClass === 'pending' ? 'clock' : 'x';

        return `
          <div class="tx-item" onclick="window.location.href='/transactions?id=${tx.id}'">
            <div class="tx-icon ${iconClass}">
              <i class="bi bi-phone-fill"></i>
            </div>
            <div class="tx-details">
              <div class="tx-title">${tx.phone || 'Unknown'}</div>
              <div class="tx-meta">
                <span>${NETWORK_NAMES[network] || network.toUpperCase()}</span>
                <span>•</span>
                <span>${formatRelativeTime(tx.created_at)}</span>
              </div>
            </div>
            <div class="tx-right">
              <div class="tx-amount">${money(tx.amount)}</div>
              <div class="tx-charged">Paid: ${money(tx.amount_charged)}</div>
              <div class="tx-status ${statusClass}">
                <i class="bi bi-${statusIcon}"></i>
                ${IAState.label(tx.status)}
              </div>
            </div>
          </div>
        `;
      }).join('');

    } catch (err) {
      console.error('Failed to load transactions:', err);
      recentBox.innerHTML = `
        <div class="empty-tx">
          <i class="bi bi-exclamation-triangle"></i>
          <h6>Failed to load</h6>
          <p>Could not load transactions</p>
        </div>
      `;
    }
  }

  // ========================================
  // GREETING
  // ========================================

  function setGreeting() {
    const hour = new Date().getHours();
    let greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const el = document.getElementById('greetingText');
    if (el) el.textContent = greeting + '!';
  }

  // ========================================
  // ESC KEY TO CLOSE MODALS
  // ========================================

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllModals();
    }
  });

  // ========================================
  // INITIALIZE
  // ========================================

  setGreeting();

  // Load config FIRST, then everything else
  await loadConfig();

  loadRecentTransactions();
  updateSummary();

  if (window.App?.loadHeader) {
    window.App.loadHeader();
  }

  console.log('Airtime page initialized!');
});
