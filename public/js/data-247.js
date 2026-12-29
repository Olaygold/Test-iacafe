
// /js/data.js - Buy Data Page
document.addEventListener('DOMContentLoaded', async () => {

  // ========================================
  // HELPERS
  // ========================================

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const money = (n) => '₦' + Number(n || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const escapeHtml = (s = '') => String(s).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));

  function normalizePhone(raw) {
    let d = String(raw || '').replace(/\D+/g, '');
    if (d.startsWith('+234')) d = '0' + d.slice(4);
    else if (d.startsWith('234') && d.length > 10) d = '0' + d.slice(3);
    if (d.length === 10 && !d.startsWith('0')) d = '0' + d;
    return d.slice(0, 11);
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

  // ========================================
  // TOAST NOTIFICATION SYSTEM
  // ========================================

  let toastTimeout = null;

  function showToast(type, title, message, duration = 5000) {
    const toast = $('#toastNotification');
    const toastIcon = toast.querySelector('.toast-icon i');
    const toastTitle = toast.querySelector('.toast-title');
    const toastMessage = toast.querySelector('.toast-message');
    const toastProgress = toast.querySelector('.toast-progress');

    // Set content
    toastTitle.textContent = title;
    toastMessage.textContent = message;

    // Reset classes
    toast.classList.remove('success', 'error', 'info', 'warning', 'show');
    toastIcon.className = 'bi';

    // Set type
    switch (type) {
      case 'success':
        toast.classList.add('success');
        toastIcon.classList.add('bi-check-circle-fill');
        break;
      case 'error':
        toast.classList.add('error');
        toastIcon.classList.add('bi-x-circle-fill');
        break;
      case 'warning':
        toast.classList.add('warning');
        toastIcon.classList.add('bi-exclamation-triangle-fill');
        break;
      default:
        toast.classList.add('info');
        toastIcon.classList.add('bi-info-circle-fill');
    }

    // Reset progress animation
    toastProgress.style.animation = 'none';
    toastProgress.offsetHeight; // Trigger reflow
    toastProgress.style.animation = '';

    // Show toast
    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    // Clear existing timeout
    if (toastTimeout) clearTimeout(toastTimeout);

    // Auto hide
    toastTimeout = setTimeout(() => {
      hideToast();
    }, duration);
  }

  window.hideToast = function() {
    const toast = $('#toastNotification');
    toast.classList.remove('show');
    if (toastTimeout) {
      clearTimeout(toastTimeout);
      toastTimeout = null;
    }
  };

  // ========================================
  // MODAL HELPERS
  // ========================================

  function openModal(modal) {
    if (!modal) return;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(modal) {
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  function closeAllModals() {
    $$('.modal-overlay').forEach(m => closeModal(m));
  }

  // ========================================
  // INITIALIZATION
  // ========================================

  // Initialize common functions
  if (typeof Common !== 'undefined') {
    Common.greet && Common.greet();
    Common.loadOffcanvas && Common.loadOffcanvas();
    Common.loadDashboardPieces && Common.loadDashboardPieces();
  }

  // ========================================
  // ELEMENTS
  // ========================================

  const networkGrid = $('#networkGrid');
  const searchInput = $('#searchInput');
  const searchWrapper = $('#searchWrapper');
  const clearSearchBtn = $('#clearSearchBtn');
  const plansGrid = $('#plansGrid');
  const plansStatus = $('#plansStatus');
  const plansCount = $('#plansCount');
  const typeFilters = $('#typeFilters');
  const recentTxBox = $('#recentTx');

  // Modals
  const planDetailsModal = $('#planDetailsModal');
  const confirmModal = $('#dataConfirmModal');
  const pinModal = $('#dataPinModal');
  const processingModal = $('#processingModal');
  const successModal = $('#successModal');

  // Modal elements
  const planTitle = $('#planTitle');
  const planBody = $('#planBody');
  const confirmDetails = $('#confirmDetails');
  const buyPhone = $('#buyPhone');
  const buyError = $('#buyError');
  const buyErrorText = $('#buyErrorText');
  const pinInput = $('#buyPin');
  const pinErr = $('#pinErr');
  const pinErrText = $('#pinErrText');
  const successDetails = $('#successDetails');
  const successMessage = $('#successMessage');

  // ========================================
  // STATE
  // ========================================

  let currentNetworkId = 1;
  let currentNetworkName = 'MTN';
  let currentNetworkClass = 'mtn';
  let plans = [];
  let filteredPlans = [];
  let selectedPlan = null;
  let currentTypeFilter = 'all';

  // ========================================
  // SKELETON LOADERS
  // ========================================

  function setSkeleton(count = 6) {
    plansGrid.innerHTML = '';
    for (let i = 0; i < count; i++) {
      const skeleton = document.createElement('div');
      skeleton.className = 'plan-skeleton';
      skeleton.innerHTML = `
        <div class="skeleton-line short"></div>
        <div class="skeleton-line long"></div>
        <div class="skeleton-line medium"></div>
        <div class="skeleton-line price"></div>
      `;
      plansGrid.appendChild(skeleton);
    }
  }

  function setTxSkeleton(count = 3) {
    recentTxBox.innerHTML = '';
    for (let i = 0; i < count; i++) {
      const skeleton = document.createElement('div');
      skeleton.className = 'tx-skeleton';
      skeleton.innerHTML = `
        <div class="skeleton-icon"></div>
        <div class="skeleton-lines">
          <div class="skeleton-line medium"></div>
          <div class="skeleton-line short"></div>
        </div>
      `;
      recentTxBox.appendChild(skeleton);
    }
  }

  // ========================================
  // NETWORK SELECTION
  // ========================================

  networkGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.network-card');
    if (!card) return;

    // Update active state
    $$('.network-card', networkGrid).forEach(n => n.classList.remove('active'));
    card.classList.add('active');

    // Update state
    currentNetworkId = Number(card.dataset.netId);
    currentNetworkName = card.dataset.netName;
    currentNetworkClass = card.classList.contains('mtn') ? 'mtn' :
                          card.classList.contains('airtel') ? 'airtel' :
                          card.classList.contains('glo') ? 'glo' :
                          card.classList.contains('nmobile') ? 'nmobile' : 'smile';

    // Reset filters
    currentTypeFilter = 'all';
    $$('.type-chip', typeFilters).forEach(c => c.classList.remove('active'));
    $('.type-chip[data-type="all"]', typeFilters)?.classList.add('active');

    // Load plans
    loadPlans(currentNetworkId);
  });

  // ========================================
  // SEARCH
  // ========================================

  let searchDebounce = null;

  searchInput.addEventListener('input', () => {
    // Toggle clear button visibility
    if (searchInput.value.length > 0) {
      searchWrapper.classList.add('has-value');
    } else {
      searchWrapper.classList.remove('has-value');
    }

    // Debounced search
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      filterAndRenderPlans();
    }, 200);
  });

  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchWrapper.classList.remove('has-value');
    searchInput.focus();
    filterAndRenderPlans();
  });

  // ========================================
  // TYPE FILTERS
  // ========================================

  typeFilters.addEventListener('click', (e) => {
    const chip = e.target.closest('.type-chip');
    if (!chip) return;

    $$('.type-chip', typeFilters).forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    currentTypeFilter = chip.dataset.type;
    filterAndRenderPlans();
  });

  // ========================================
  // LOAD PLANS
  // ========================================

  async function loadPlans(networkId) {
    selectedPlan = null;
    setSkeleton(6);

    plansStatus.innerHTML = '<i class="bi bi-hourglass-split"></i><span>Loading plans...</span>';
    plansStatus.classList.add('loading');

    try {
      const response = await fetch(`/api/247/plans?network_id=${encodeURIComponent(networkId)}`, {
        credentials: 'include'
      });
      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.msg || 'Failed to load plans');
      }

      plans = data.data || [];
      plansStatus.innerHTML = `<i class="bi bi-check-circle-fill"></i><span>${plans.length} plan(s) available</span>`;
      plansStatus.classList.remove('loading');

      filterAndRenderPlans();

    } catch (error) {
      console.error('Load plans error:', error);
      plansGrid.innerHTML = `
        <div class="plans-empty">
          <i class="bi bi-exclamation-triangle"></i>
          <h5>Failed to Load Plans</h5>
          <p>${escapeHtml(error.message)}</p>
        </div>
      `;
      plansStatus.innerHTML = '<i class="bi bi-x-circle"></i><span>Error</span>';
      plansStatus.classList.remove('loading');
    }
  }

  // ========================================
  // FILTER & RENDER PLANS
  // ========================================

  function filterAndRenderPlans() {
    const searchQuery = (searchInput.value || '').trim().toLowerCase();

    filteredPlans = plans.filter(plan => {
      // Type filter
      if (currentTypeFilter !== 'all') {
        const planType = (plan.data_type || '').toLowerCase();
        if (!planType.includes(currentTypeFilter)) return false;
      }

      // Search filter
      if (searchQuery) {
        const searchFields = [
          plan.name,
          plan.data_type,
          plan.validity,
          plan.data_plan,
          String(plan.user_price)
        ].join(' ').toLowerCase();

        if (!searchFields.includes(searchQuery)) return false;
      }

      return true;
    });

    plansCount.textContent = filteredPlans.length;
    renderPlans(filteredPlans);
  }

  function renderPlans(plansList) {
    if (!plansList.length) {
      plansGrid.innerHTML = `
        <div class="plans-empty">
          <i class="bi bi-inbox"></i>
          <h5>No Plans Found</h5>
          <p>Try adjusting your filters or search query</p>
        </div>
      `;
      return;
    }

    plansGrid.innerHTML = '';

    plansList.forEach(plan => {
      const card = document.createElement('div');
      card.className = 'plan-card';
      card.innerHTML = `
        <div class="plan-header">
          <span class="plan-network-badge ${currentNetworkClass}">${escapeHtml(currentNetworkName)}</span>
          ${plan.data_type ? `<span class="plan-type-badge">${escapeHtml(plan.data_type)}</span>` : ''}
        </div>
        <div class="plan-data">${escapeHtml(plan.name || 'Data Plan')}</div>
        <div class="plan-validity">
          <i class="bi bi-calendar3"></i>
          ${escapeHtml(plan.validity || 'Check plan')}
        </div>
        <div class="plan-footer">
          <div class="plan-price">${money(plan.user_price)}</div>
          <button class="plan-buy-btn" data-action="buy" aria-label="Buy this plan">
            <i class="bi bi-cart-plus"></i>
          </button>
        </div>
      `;

      // Click handlers
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-action="buy"]')) {
          selectedPlan = {
            data_plan: plan.data_plan,
            name: plan.name,
            price: Number(plan.user_price),
            validity: plan.validity,
            data_type: plan.data_type
          };
          openConfirmModal();
        } else {
          openPlanDetailsModal(plan);
        }
      });

      plansGrid.appendChild(card);
    });
  }

  // ========================================
  // PLAN DETAILS MODAL
  // ========================================

  function openPlanDetailsModal(plan) {
    planTitle.textContent = plan.name || 'Plan Details';
    planBody.innerHTML = `
      <div class="modal-detail-row">
        <span class="modal-detail-label">Network</span>
        <span class="modal-detail-value">${escapeHtml(currentNetworkName)}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Data Plan</span>
        <span class="modal-detail-value">${escapeHtml(plan.name || '—')}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Validity</span>
        <span class="modal-detail-value">${escapeHtml(plan.validity || '—')}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Type</span>
        <span class="modal-detail-value">${escapeHtml(plan.data_type || '—')}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Plan ID</span>
        <span class="modal-detail-value">${escapeHtml(plan.data_plan || '—')}</span>
      </div>
      <div class="modal-detail-row total">
        <span class="modal-detail-label">Price</span>
        <span class="modal-detail-value">${money(plan.user_price)}</span>
      </div>
    `;

    // Store plan for selection
    $('#selectPlanBtn').onclick = () => {
      closeModal(planDetailsModal);
      selectedPlan = {
        data_plan: plan.data_plan,
        name: plan.name,
        price: Number(plan.user_price),
        validity: plan.validity,
        data_type: plan.data_type
      };
      openConfirmModal();
    };

    openModal(planDetailsModal);
  }

  // Close plan details modal
  $('#closePlanBtn').addEventListener('click', () => closeModal(planDetailsModal));
  planDetailsModal.addEventListener('click', (e) => {
    if (e.target === planDetailsModal) closeModal(planDetailsModal);
  });

  // ========================================
  // CONFIRM MODAL
  // ========================================

  function openConfirmModal() {
    if (!selectedPlan) return;

    confirmDetails.innerHTML = `
      <div class="modal-detail-row">
        <span class="modal-detail-label">Network</span>
        <span class="modal-detail-value">${escapeHtml(currentNetworkName)}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Plan</span>
        <span class="modal-detail-value">${escapeHtml(selectedPlan.name)}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Validity</span>
        <span class="modal-detail-value">${escapeHtml(selectedPlan.validity || '—')}</span>
      </div>
      <div class="modal-detail-row total">
        <span class="modal-detail-label">Amount</span>
        <span class="modal-detail-value">${money(selectedPlan.price)}</span>
      </div>
    `;

    buyPhone.value = '';
    buyError.classList.remove('show');
    openModal(confirmModal);
    setTimeout(() => buyPhone.focus(), 300);
  }

  // Confirm modal buttons
  $('#cancelConfirmBtn').addEventListener('click', () => closeModal(confirmModal));
  confirmModal.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeModal(confirmModal);
  });

  // Proceed to PIN
  $('#proceedPinBtn').addEventListener('click', () => {
    const phone = normalizePhone(buyPhone.value);

    if (!/^\d{11}$/.test(phone)) {
      buyErrorText.textContent = 'Please enter a valid 11-digit phone number';
      buyError.classList.add('show');
      buyPhone.focus();
      return;
    }

    buyError.classList.remove('show');
    closeModal(confirmModal);
    openPinModal();
  });

  // ========================================
  // PIN MODAL
  // ========================================

  function openPinModal() {
    pinInput.value = '';
    pinErr.classList.remove('show');
    openModal(pinModal);
    setTimeout(() => pinInput.focus(), 300);
  }

  // PIN modal buttons
  $('#cancelPinBtn').addEventListener('click', () => closeModal(pinModal));
  pinModal.addEventListener('click', (e) => {
    if (e.target === pinModal) closeModal(pinModal);
  });

  // Confirm purchase
  $('#confirmBuyBtn').addEventListener('click', processPurchase);

  // Allow Enter key to submit PIN
  pinInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      processPurchase();
    }
  });

  // ========================================
  // PROCESS PURCHASE
  // ========================================

  async function processPurchase() {
    const pin = (pinInput.value || '').trim();

    if (!/^\d{4}$/.test(pin)) {
      pinErrText.textContent = 'Please enter a valid 4-digit PIN';
      pinErr.classList.add('show');
      pinInput.focus();
      return;
    }

    pinErr.classList.remove('show');
    closeModal(pinModal);
    openModal(processingModal);

    try {
      const response = await fetch('/api/247/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          network: currentNetworkId,
          data_plan: selectedPlan.data_plan, quoted_price:selectedPlan.price,requestId:(selectedPlan.reference ||= crypto.randomUUID()),
          phone: normalizePhone(buyPhone.value),
          pin
        })
      });

      const data = await response.json();
      closeModal(processingModal);

      if (data.status==='PROCESSING'||data.status==='DUPLICATE'||response.status>=500) {showToast('info','Check history','Delivery not confirmed. Check your order before trying again.');return;}
      if (!response.ok || data.success === false) {
        showToast('error', 'Purchase Failed', data.msg || 'Something went wrong. Please try again.');
        return;
      }

      // Determine success or processing status
      const status = String(data.status || '').toUpperCase();

      if (status === 'SUCCESS') {
        openSuccessModal(data);
        showToast('success', 'Success!', 'Your data bundle has been delivered.');
      } else {
        showToast('info', 'Processing', 'Your order is being processed. Please wait...');
      }

      // Refresh wallet and transactions
      if (typeof Common !== 'undefined' && Common.loadDashboardPieces) {
        Common.loadDashboardPieces();
      }
      await loadRecentTx();

    } catch (error) {
      console.error('Purchase error:', error);
      closeModal(processingModal);
      showToast('error', 'Error', 'Check transaction history before trying again.');
    } finally {
      pinInput.value = '';
    }
  }

  // ========================================
  // SUCCESS MODAL
  // ========================================

  function openSuccessModal(data) {
    successMessage.textContent = data.message || 'Your data bundle has been delivered successfully.';
    successDetails.innerHTML = `
      <div class="modal-detail-row">
        <span class="modal-detail-label">Network</span>
        <span class="modal-detail-value">${escapeHtml(currentNetworkName)}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Plan</span>
        <span class="modal-detail-value">${escapeHtml(selectedPlan.name)}</span>
      </div>
      <div class="modal-detail-row">
        <span class="modal-detail-label">Phone</span>
        <span class="modal-detail-value">${escapeHtml(normalizePhone(buyPhone.value))}</span>
      </div>
      <div class="modal-detail-row total">
        <span class="modal-detail-label">Amount Paid</span>
        <span class="modal-detail-value">${money(selectedPlan.price)}</span>
      </div>
    `;
    openModal(successModal);
  }

  $('#closeSuccessBtn').addEventListener('click', () => closeModal(successModal));
  successModal.addEventListener('click', (e) => {
    if (e.target === successModal) closeModal(successModal);
  });

  // ========================================
  // RECENT TRANSACTIONS
  // ========================================

  async function loadRecentTx() {
    setTxSkeleton(3);

    try {
      const response = await fetch('/api/transactions?type=data&limit=5', {
        credentials: 'include'
      });
      const data = await response.json();
      const items = data.success ? (data.transactions || data.data || []) : [];

      if (!items.length) {
        recentTxBox.innerHTML = `
          <div class="tx-empty">
            <i class="bi bi-inbox"></i>
            <p>No recent data purchases</p>
          </div>
        `;
        return;
      }

      recentTxBox.innerHTML = items.slice(0, 5).map(tx => {
        const network = getNetworkFromProduct(tx.product || tx.service_id || '');
        const status = normalizeStatus(tx.status);
        const statusClass = getStatusClass(status);
        const statusIcon = statusClass === 'success' ? 'check' :
                          statusClass === 'pending' ? 'clock' : 'x';

        return `
          <div class="tx-item" onclick="window.location.href='/transactions?id=${tx.id}'">
            <div class="tx-icon ${network}">
              <i class="bi bi-wifi"></i>
            </div>
            <div class="tx-details">
              <div class="tx-title">${escapeHtml(tx.product || 'Data Bundle')}</div>
              <div class="tx-meta">
                <span>${escapeHtml(tx.phone || '')}</span>
                <span>•</span>
                <span>${formatRelativeTime(tx.created_at)}</span>
              </div>
            </div>
            <div class="tx-right">
              <div class="tx-amount">${money(tx.amount)}</div>
              <div class="tx-status ${statusClass}">
                <i class="bi bi-${statusIcon}"></i>
                ${escapeHtml(status)}
              </div>
            </div>
          </div>
        `;
      }).join('');

    } catch (error) {
      console.error('Load recent transactions error:', error);
      recentTxBox.innerHTML = `
        <div class="tx-empty">
          <i class="bi bi-exclamation-triangle"></i>
          <p>Failed to load transactions</p>
        </div>
      `;
    }
  }

  function getNetworkFromProduct(product) {
    const p = product.toLowerCase();
    if (p.includes('mtn')) return 'mtn';
    if (p.includes('airtel')) return 'airtel';
    if (p.includes('glo')) return 'glo';
    if (p.includes('9mobile') || p.includes('etisalat')) return 'nmobile';
    if (p.includes('smile')) return 'smile';
    return 'mtn';
  }

  function normalizeStatus(status) {
    const s = (status || '').toLowerCase();
    if (s.includes('success') || s.includes('completed')) return 'success';
    if (s.includes('pending') || s.includes('processing')) return 'processing';
    if (s.includes('refund')) return 'refunded';
    return 'failed';
  }

  function getStatusClass(status) {
    if (status === 'success') return 'success';
    if (status === 'processing' || status === 'pending') return 'pending';
    if (status === 'refunded') return 'refunded';
    return 'failed';
  }

  // ========================================
  // GREETING
  // ========================================

  function setGreeting() {
    const hour = new Date().getHours();
    let greeting;
    if (hour < 12) greeting = 'Good morning';
    else if (hour < 17) greeting = 'Good afternoon';
    else greeting = 'Good evening';

    const greetingEl = $('#greetingText');
    if (greetingEl) greetingEl.textContent = greeting + '!';
  }

  // ========================================
  // KEYBOARD SHORTCUTS
  // ========================================

  document.addEventListener('keydown', (e) => {
    // Escape to close modals
    if (e.key === 'Escape') {
      closeAllModals();
    }
  });

  // ========================================
  // INITIALIZE
  // ========================================

  setGreeting();
  await loadPlans(currentNetworkId);
  await loadRecentTx();
});
