
// /js/cable-tv.js
document.addEventListener('DOMContentLoaded', async () => {
  
  // ============================================
  // INITIALIZATION
  // ============================================
  
  if (typeof Common !== 'undefined') {
    Common.greet?.();
    await Common.loadOffcanvas?.();
    await Common.loadDashboardPieces?.();
  }

  // ============================================
  // DOM HELPERS
  // ============================================
  
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ============================================
  // ELEMENT REFERENCES
  // ============================================
  
  // Provider selection
  const providerGrid = $('#providerGrid');
  const providerCards = $$('.provider-card');
  
  // Customer verification
  const customerId = $('#customerId');
  const verifyBtn = $('#verifyBtn');
  const customerCard = $('#customerCard');
  
  // Packages
  const packagesSection = $('#packagesSection');
  const packagesGrid = $('#packagesGrid');
  const packageSearch = $('#packageSearch');
  
  // Payment
  const paymentSection = $('#paymentSection');
  const subTypeSel = $('#subType');
  const amountInput = $('#amount');
  const pinInput = $('#pin');
  const payBtn = $('#payBtn');
  
  // Summary
  const summaryProvider = $('#summaryProvider');
  const summarySmartcard = $('#summarySmartcard');
  const summaryCustomer = $('#summaryCustomer');
  const summaryPackage = $('#summaryPackage');
  const summaryType = $('#summaryType');
  const summaryTotal = $('#summaryTotal');
  
  // Modal
  const confirmModal = $('#confirmModal');
  const modalCloseBtn = $('#modalCloseBtn');
  const cancelBtn = $('#cancelBtn');
  const confirmPayBtn = $('#confirmPayBtn');
  
  // Transactions
  const transactionsContainer = $('#transactionsContainer');
  const btnRefreshTx = $('#btnRefreshTx');
  
  // Toast
  const toastEl = $('#toastNotification');

  // ============================================
  // STATE
  // ============================================
  
  const state = {
    provider: null,
    customerId: null,
    customerData: null,
    variations: [],
    selectedPackage: null,
    isProcessing: false
  };

  // ============================================
  // PROVIDERS CONFIG
  // ============================================
  
  const PROVIDERS = {
    dstv: { name: 'DStv', icon: 'DStv', class: 'dstv' },
    gotv: { name: 'GOtv', icon: 'GOtv', class: 'gotv' },
    startimes: { name: 'Startimes', icon: 'Star', class: 'startimes' },
    showmax: { name: 'Showmax', icon: 'Show', class: 'showmax' }
  };

  // ============================================
  // UTILITY FUNCTIONS
  // ============================================
  
  const money = n => '₦' + Number(n || 0).toLocaleString();
  const onlyDigits = s => String(s || '').replace(/\D+/g, '');
  const isValidPin = p => /^\d{4}$/.test(String(p || '').trim());
  
  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function formatDate(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-NG', { 
      day: 'numeric', 
      month: 'short', 
      year: 'numeric' 
    });
  }

  function formatDateTime(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-NG', { 
      day: 'numeric', 
      month: 'short', 
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatTimeAgo(dateStr) {
    const d = new Date(dateStr);
    const now = new Date();
    const diff = Math.floor((now - d) / 1000);
    
    if (diff < 60) return 'Just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return formatDate(dateStr);
  }

  // ============================================
  // TOAST NOTIFICATION SYSTEM
  // ============================================
  
  function showToast(message, type = 'success', title = null) {
    CafeUI.notify(message ?? '', type, title);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
  }

  window.hideToast = hideToast;

  // ============================================
  // BUTTON LOADING STATE
  // ============================================
  
  function setButtonLoading(btn, loading, text = 'Processing...') {
    if (!btn) return;
    if (loading) {
      btn.dataset.originalHtml = btn.innerHTML;
      btn.disabled = true;
      const btnText = btn.querySelector('.btn-text') || btn.querySelector('span:not(.spinner-border)');
      if (btnText) {
        btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
      } else {
        btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
      }
    } else {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.originalHtml || btn.innerHTML;
      delete btn.dataset.originalHtml;
    }
  }

  // ============================================
  // MODAL FUNCTIONS
  // ============================================
  
  function openModal() {
    if (confirmModal) {
      confirmModal.classList.add('show');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModal() {
    if (confirmModal) {
      confirmModal.classList.remove('show');
      document.body.style.overflow = '';
    }
  }

  // ============================================
  // PROVIDER SELECTION
  // ============================================
  
  function initProviderSelection() {
    providerCards.forEach(card => {
      card.addEventListener('click', () => {
        // Remove active from all
        providerCards.forEach(c => c.classList.remove('active'));
        // Add active to clicked
        card.classList.add('active');
        // Update state
        state.provider = card.dataset.provider;
        
        // Reset downstream state
        state.customerData = null;
        state.variations = [];
        state.selectedPackage = null;
        
        // Hide customer card and packages
        customerCard?.classList.remove('show');
        packagesSection?.classList.remove('show');
        
        // Update summary
        updateSummary();
        updatePayButton();
        
        // Visual feedback
        card.style.transform = 'scale(0.95)';
        setTimeout(() => card.style.transform = '', 150);
      });

      // Keyboard support
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });
    });
  }

  // ============================================
  // CUSTOMER VERIFICATION
  // ============================================
  
  async function verifyCustomer() {
    const provider = state.provider;
    const customer_id = onlyDigits(customerId?.value);

    if (!provider) {
      showToast('Please select a TV provider', 'warning');
      return;
    }

    if (!customer_id || customer_id.length < 8) {
      showToast('Enter a valid smartcard/IUC number', 'warning');
      customerId?.focus();
      return;
    }

    setButtonLoading(verifyBtn, true, 'Verifying...');

    try {
      const res = await fetch('/api/tv/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ 
          service_id: provider, 
          customer_id 
        })
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.msg || 'Verification failed');
      }

      // Store customer data
      state.customerId = customer_id;
      state.customerData = data.data || {};

      // Update customer card
      displayCustomerInfo(state.customerData);
      
      // Load packages automatically
      await loadPackages();

      showToast('Customer verified successfully', 'success');

    } catch (err) {
      console.error('Verification error:', err);
      state.customerData = null;
      customerCard?.classList.remove('show');
      packagesSection?.classList.remove('show');
      showToast(err.message || 'Verification failed', 'error');
    } finally {
      setButtonLoading(verifyBtn, false);
    }
  }

  function displayCustomerInfo(data) {
    if (!customerCard) return;

    const nameEl = $('#customerName');
    const statusEl = $('#customerStatus');
    const smartcardEl = $('#customerSmartcard');
    const bouquetEl = $('#customerBouquet');
    const dueDateEl = $('#customerDueDate');
    const renewalEl = $('#customerRenewal');

    if (nameEl) nameEl.textContent = data.customer_name || 'Customer';
    if (statusEl) statusEl.textContent = data.status || 'Verified';
    if (smartcardEl) smartcardEl.textContent = state.customerId || '-';
    if (bouquetEl) bouquetEl.textContent = data.current_bouquet || '-';
    if (dueDateEl) dueDateEl.textContent = formatDate(data.due_date) || '-';
    if (renewalEl) renewalEl.textContent = money(data.renewal_amount || 0);

    customerCard.classList.add('show');
    
    // Update summary
    updateSummary();
  }

  // ============================================
  // LOAD PACKAGES
  // ============================================
  
  async function loadPackages() {
    if (!state.provider) return;

    try {
      const res = await fetch(`/api/tv/variations?service_id=${encodeURIComponent(state.provider)}`, { 
        credentials: 'include' 
      });
      
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.msg || 'Failed to load packages');
      }

      state.variations = data.variations || [];
      renderPackages(state.variations);
      
      if (state.variations.length > 0) {
        packagesSection?.classList.add('show');
      }

    } catch (err) {
      console.error('Load packages error:', err);
      showToast(err.message || 'Failed to load packages', 'error');
    }
  }

  function renderPackages(packages) {
    if (!packagesGrid) return;

    state.selectedPackage = null;
    updatePayButton();

    if (!packages.length) {
      packagesGrid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <div class="empty-state-icon"><i class="bi bi-collection"></i></div>
          <h4>No Packages Available</h4>
          <p>No packages found for this provider</p>
        </div>
      `;
      return;
    }

    packagesGrid.innerHTML = packages.map(pkg => `
      <div class="package-card" data-variation-id="${pkg.variation_id}" data-price="${pkg.price}">
        <div class="package-check"><i class="bi bi-check"></i></div>
        <div class="package-name">${escapeHtml(pkg.name || 'Package')}</div>
        <div class="package-duration">
          <i class="bi bi-calendar3"></i>
          <span>${escapeHtml(pkg.duration || '30 days')}</span>
        </div>
        <div class="package-price">${money(pkg.price)}</div>
      </div>
    `).join('');

    // Attach click handlers
    packagesGrid.querySelectorAll('.package-card').forEach(card => {
      card.addEventListener('click', () => selectPackage(card));
    });
  }

  function selectPackage(card) {
    const variationId = card.dataset.variationId;
    const price = parseFloat(card.dataset.price) || 0;

    // Find package in variations
    const pkg = state.variations.find(p => p.variation_id === variationId);
    if (!pkg) return;

    // Update selection
    packagesGrid.querySelectorAll('.package-card').forEach(c => c.classList.remove('selected'));
    card.classList.add('selected');

    state.selectedPackage = pkg;

    // Update amount
    if (amountInput) {
      if (subTypeSel?.value === 'renew' && state.customerData?.renewal_amount) {
        amountInput.value = state.customerData.renewal_amount;
      } else {
        amountInput.value = price;
      }
    }

    // Update summary and button
    updateSummary();
    updatePayButton();

    // Visual feedback
    card.style.transform = 'scale(0.97)';
    setTimeout(() => card.style.transform = '', 150);
  }

  // Package search
  packageSearch?.addEventListener('input', () => {
    const query = packageSearch.value.toLowerCase().trim();
    
    if (!query) {
      renderPackages(state.variations);
      return;
    }

    const filtered = state.variations.filter(pkg => 
      (pkg.name || '').toLowerCase().includes(query) ||
      (pkg.variation_id || '').toLowerCase().includes(query)
    );

    renderPackages(filtered);
  });

  // ============================================
  // SUBSCRIPTION TYPE CHANGE
  // ============================================
  
  subTypeSel?.addEventListener('change', () => {
    if (subTypeSel.value === 'renew' && state.customerData?.renewal_amount) {
      amountInput.value = state.customerData.renewal_amount;
    } else if (state.selectedPackage) {
      amountInput.value = state.selectedPackage.price || '';
    } else {
      amountInput.value = '';
    }
    
    updateSummary();
  });

  // ============================================
  // UPDATE SUMMARY
  // ============================================
  
  function updateSummary() {
    const providerInfo = PROVIDERS[state.provider] || { name: '-' };
    
    if (summaryProvider) summaryProvider.textContent = providerInfo.name;
    if (summarySmartcard) summarySmartcard.textContent = state.customerId || '-';
    if (summaryCustomer) summaryCustomer.textContent = state.customerData?.customer_name || '-';
    if (summaryPackage) summaryPackage.textContent = state.selectedPackage?.name || '-';
    if (summaryType) summaryType.textContent = subTypeSel?.value === 'renew' ? 'Renewal' : 'Change';
    
    const amount = amountInput?.value || state.selectedPackage?.price || 0;
    if (summaryTotal) summaryTotal.textContent = money(amount);

    // Update pay button text
    const payBtnText = $('#payBtnText');
    if (payBtnText && amount) {
      payBtnText.textContent = `Confirm & Pay ${money(amount)}`;
    }
  }

  // ============================================
  // UPDATE PAY BUTTON
  // ============================================
  
  function updatePayButton() {
    if (!payBtn) return;

    const canPay = state.provider && 
                   state.customerData && 
                   state.selectedPackage;

    payBtn.disabled = !canPay;
  }

  // ============================================
  // PAYMENT FLOW
  // ============================================
  
  function initPayment() {
    payBtn?.addEventListener('click', () => {
      // Validate
      if (!state.provider) {
        showToast('Please select a TV provider', 'warning');
        return;
      }

      if (!state.customerData) {
        showToast('Please verify customer first', 'warning');
        return;
      }

      if (!state.selectedPackage) {
        showToast('Please select a package', 'warning');
        return;
      }

      const pin = pinInput?.value.trim();
      if (!isValidPin(pin)) {
        showToast('Enter your 4-digit wallet PIN', 'warning');
        pinInput?.focus();
        return;
      }

      // Show confirmation modal
      showConfirmModal();
    });
  }

  function showConfirmModal() {
    const providerInfo = PROVIDERS[state.provider] || { name: state.provider };
    const subType = subTypeSel?.value === 'renew' ? 'Renewal' : 'Change';
    const amount = amountInput?.value || state.selectedPackage?.price || 0;

    // Update modal content
    const confirmProvider = $('#confirmProvider');
    const confirmSmartcard = $('#confirmSmartcard');
    const confirmCustomer = $('#confirmCustomer');
    const confirmPackage = $('#confirmPackage');
    const confirmType = $('#confirmType');
    const confirmAmount = $('#confirmAmount');

    if (confirmProvider) confirmProvider.textContent = providerInfo.name;
    if (confirmSmartcard) confirmSmartcard.textContent = state.customerId || '-';
    if (confirmCustomer) confirmCustomer.textContent = state.customerData?.customer_name || '-';
    if (confirmPackage) confirmPackage.textContent = state.selectedPackage?.name || '-';
    if (confirmType) confirmType.textContent = subType;
    if (confirmAmount) confirmAmount.textContent = money(amount);

    openModal();
  }

  async function processPayment() {
    if (state.isProcessing) return;

    const subType = subTypeSel?.value || 'change';
    const pin = pinInput?.value.trim();
    const amount = subType === 'renew' ? Number(amountInput?.value) : null;

    state.isProcessing = true;
    setButtonLoading(confirmPayBtn, true, 'Processing...');

    try {
      const payload = {
        service_id: state.provider,
        customer_id: state.customerId,
        variation_id: state.selectedPackage.variation_id,
        subscription_type: subType,
        pin
      };

      if (subType === 'renew' && amount) {
        payload.amount = amount;
      }

      const res = await fetch('/api/tv/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.msg || 'Purchase failed');
      }

      // Success!
      closeModal();
      const displayStatus = res.status === 202 ? 'processing' : String(data.trx?.status || 'processing').toLowerCase();
      CafeUI.report(displayStatus, data.trx?.request_id);

      // Confetti effect
      if (displayStatus === 'success' && typeof Common !== 'undefined' && Common.confettiBurst) {
        Common.confettiBurst();
      }

      // Clear PIN
      if (pinInput) pinInput.value = '';

      // Reset selection
      state.selectedPackage = null;
      packagesGrid?.querySelectorAll('.package-card').forEach(c => c.classList.remove('selected'));
      updatePayButton();
      updateSummary();

      // Refresh data
      if (typeof Common !== 'undefined') {
        Common.loadDashboardPieces?.();
      }
      loadTransactions(5);

    } catch (err) {
      console.error('Payment error:', err);
      showToast(err.message || 'Payment failed', 'error');
      
      // Shake modal
      const modalCard = confirmModal?.querySelector('.modal-card');
      if (modalCard) {
        modalCard.animate(
          [
            { transform: 'translateX(0)' },
            { transform: 'translateX(-10px)' },
            { transform: 'translateX(10px)' },
            { transform: 'translateX(-8px)' },
            { transform: 'translateX(8px)' },
            { transform: 'translateX(0)' }
          ],
          { duration: 400, easing: 'ease-in-out' }
        );
      }
    } finally {
      state.isProcessing = false;
      setButtonLoading(confirmPayBtn, false);
    }
  }

  // ============================================
  // MODAL EVENT HANDLERS
  // ============================================
  
  modalCloseBtn?.addEventListener('click', closeModal);
  cancelBtn?.addEventListener('click', closeModal);
  confirmPayBtn?.addEventListener('click', processPayment);

  confirmModal?.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && confirmModal?.classList.contains('show')) {
      closeModal();
    }
  });

  // ============================================
  // RECENT TRANSACTIONS
  // ============================================
  
  async function loadTransactions(limit = 5) {
    if (!transactionsContainer) return;

    transactionsContainer.innerHTML = `
      <div class="empty-state">
        <div class="spinner-border text-primary mb-3"></div>
        <p>Loading transactions...</p>
      </div>
    `;

    try {
      // Try TV-specific endpoint first
      let res = await fetch(`/api/tv/transactions?limit=${limit}`, { credentials: 'include' });
      let data = await res.json();

      // Fallback to generic transactions
      if (!res.ok || !data.success) {
        res = await fetch(`/api/transactions?type=TV&limit=${limit}`, { credentials: 'include' });
        data = await res.json();
      }

      if (!data.success) throw new Error('Failed to load');

      const transactions = data.transactions || data.data || [];

      if (!transactions.length) {
        transactionsContainer.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon"><i class="bi bi-tv"></i></div>
            <h4>No TV Subscriptions Yet</h4>
            <p>Your cable TV transactions will appear here</p>
          </div>
        `;
        return;
      }

      transactionsContainer.innerHTML = transactions.map(tx => {
        const provider = (tx.service_id || 'dstv').toLowerCase();
        const providerInfo = PROVIDERS[provider] || { name: provider, class: 'dstv', icon: 'TV' };
        const status = (tx.status || '').toLowerCase();
        const statusClass = getStatusClass(status);

        return `
          <div class="transaction-card">
            <div class="transaction-icon ${providerInfo.class}">${providerInfo.icon}</div>
            <div class="transaction-details">
              <h4>${escapeHtml(tx.product || tx.package_bouquet || 'Cable TV')}</h4>
              <p><i class="bi bi-clock me-1"></i>${formatTimeAgo(tx.created_at)} • ${escapeHtml(tx.variation_id || '-')}</p>
            </div>
            <div class="transaction-right">
              <div class="transaction-amount">${money(tx.amount_charged || tx.amount)}</div>
              <span class="transaction-status ${statusClass}">${status.toUpperCase()}</span>
            </div>
          </div>
        `;
      }).join('');

    } catch (err) {
      console.error('Load transactions error:', err);
      transactionsContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon"><i class="bi bi-exclamation-triangle"></i></div>
          <h4>Failed to Load</h4>
          <p>Could not load transactions</p>
        </div>
      `;
    }
  }

  function getStatusClass(status) {
    const s = status.toLowerCase();
    if (s.includes('success')) return 'success';
    if (s.includes('pend') || s.includes('process')) return 'pending';
    return 'failed';
  }

  btnRefreshTx?.addEventListener('click', () => {
    loadTransactions(5);
    showToast('Transactions refreshed', 'info');
  });

  // ============================================
  // EVENT BINDINGS
  // ============================================
  
  verifyBtn?.addEventListener('click', verifyCustomer);

  // Enter key on smartcard input
  customerId?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      verifyCustomer();
    }
  });

  // Copy UID from offcanvas
  document.addEventListener('click', async (e) => {
    if (e.target?.id === 'copyUID') {
      const uid = $('#userUIDDrawer')?.textContent || '';
      if (uid && uid !== '...') {
        try {
          await navigator.clipboard.writeText(uid);
          showToast('UID copied!', 'success');
        } catch {
          showToast('Could not copy', 'error');
        }
      }
    }
  });

  // ============================================
  // INITIALIZE
  // ============================================
  
  function init() {
    console.log('Initializing Cable TV page...');
    
    initProviderSelection();
    initPayment();
    loadTransactions(5);
    updateSummary();
    
    console.log('Cable TV page initialized');
  }

  init();

});
