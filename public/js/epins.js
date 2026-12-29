/**
 * ePINs Page Controller
 * Updated for new modern design
 */

(function () {
  // ========================================
  // CONFIGURATION
  // ========================================

  const CONFIG = {
    DISCOUNT_PERCENT: null,
    MIN_QTY: 1,
    MAX_QTY: 200,
    PINS_PER_PAGE: 20,
  };

  const NETWORKS = {
    mtn: { name: 'MTN', icon: 'MTN', class: 'mtn' },
    airtel: { name: 'Airtel', icon: 'AIR', class: 'airtel' },
    glo: { name: 'Glo', icon: 'GLO', class: 'glo' },
    '9mobile': { name: '9mobile', icon: '9M', class: 'nmobile' },
  };

  const PLAN_TYPES = {
    mtn: { 100: 1010, 200: 1011, 500: 1012, 1000: 1013 },
    airtel: { 100: 1040, 200: 1041, 500: 1042, 1000: 1043 },
    glo: { 100: 1020, 200: 1021, 500: 1022, 1000: 1023 },
    '9mobile': { 100: 1030, 200: 1031, 500: 1032, 1000: 1033 },
  };

  // ========================================
  // STATE
  // ========================================

  const state = {
    network: 'mtn',
    value: 100,
    quantity: 1,
    isProcessing: false,

    // Modal state
    modalRequestId: null,
    modalVouchers: [],
    modalRevealed: {},
    modalPage: 1,
    modalOrderInfo: null,
  };

  // ========================================
  // DOM HELPERS
  // ========================================

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];

  // ========================================
  // UTILITY FUNCTIONS
  // ========================================

  function formatMoney(amount) {
    const num = parseFloat(amount) || 0;
    return '₦' + num.toLocaleString('en-NG');
  }

  function formatDate(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  function formatDateTime(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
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

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ========================================
  // TOAST NOTIFICATION SYSTEM
  // ========================================

  function showToast(message, type = 'success', title = null) {
    const toast = $('#toastNotification');
    if (!toast) {
      console.log(`Toast [${type}]:`, message);
      return;
    }

    const icons = {
      success: 'bi-check-circle-fill',
      error: 'bi-exclamation-circle-fill',
      warning: 'bi-exclamation-triangle-fill',
      info: 'bi-info-circle-fill',
    };

    const titles = {
      success: 'Success',
      error: 'Error',
      warning: 'Warning',
      info: 'Info',
    };

    const iconEl = toast.querySelector('.toast-icon i');
    const titleEl = toast.querySelector('.toast-title');
    const msgEl = toast.querySelector('.toast-message');

    toast.classList.remove('success', 'error', 'warning', 'info');
    toast.classList.add(type);

    if (iconEl) iconEl.className = `bi ${icons[type] || icons.info}`;
    if (titleEl) titleEl.textContent = title || titles[type] || 'Notification';
    if (msgEl) msgEl.textContent = message;

    toast.classList.add('show');

    clearTimeout(window.toastTimer);
    window.toastTimer = setTimeout(() => hideToast(), 4000);
  }

  function hideToast() {
    const toast = $('#toastNotification');
    if (toast) toast.classList.remove('show');
  }

  // Global for onclick
  window.hideToast = hideToast;

  // ========================================
  // BUTTON LOADING STATE
  // ========================================

  function setButtonLoading(btn, loading, text = 'Processing...') {
    if (!btn) return;
    if (loading) {
      btn.dataset.originalHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
    } else {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.originalHtml || btn.innerHTML;
      delete btn.dataset.originalHtml;
    }
  }

  // ========================================
  // COPY TO CLIPBOARD
  // ========================================

  async function copyToClipboard(text, successMsg = 'Copied!') {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        // Fallback
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      showToast(successMsg, 'success');
      return true;
    } catch (e) {
      showToast('Failed to copy', 'error');
      return false;
    }
  }

  // ========================================
  // LOAD HEADER DATA
  // ========================================

  async function loadHeader() {
    try {
      const res = await fetch('/api/dashboard', { credentials: 'include' });
      const data = await res.json();

      if (data && data.success && data.user) {
        const nameEl = $('#headerUserName');
        const balEl = $('#headerBalance');
        const greetEl = $('#headerGreeting');

        if (nameEl) nameEl.textContent = data.user.full_name || 'User';
        if (balEl) balEl.textContent = formatMoney(data.user.balance || 0);

        if (greetEl) {
          const hour = new Date().getHours();
          let greeting = 'Good day!';
          if (hour < 12) greeting = 'Good morning! ☀️';
          else if (hour < 17) greeting = 'Good afternoon! 🌤️';
          else greeting = 'Good evening! 🌙';
          greetEl.textContent = greeting;
        }

        // Store user data
        window.CUR_USER = data.user;

        // Auto-fill email if available
        const emailInput = $('#inputEmail');
        if (emailInput && !emailInput.value && data.user.email) {
          emailInput.placeholder = data.user.email;
        }
      }
    } catch (err) {
      console.warn('Header load error:', err);
      const nameEl = $('#headerUserName');
      if (nameEl) nameEl.textContent = 'Welcome';
    }
  }

  // ========================================
  // NETWORK SELECTION
  // ========================================

  function initNetworkSelection() {
    const grid = $('#networkGrid');
    if (!grid) return;

    const cards = grid.querySelectorAll('.network-card');

    cards.forEach((card) => {
      card.addEventListener('click', () => {
        // Remove active from all
        cards.forEach((c) => c.classList.remove('active'));
        // Add active to clicked
        card.classList.add('active');
        // Update state
        state.network = card.dataset.network;
        // Update summary
        updateSummary();

        // Visual feedback
        card.style.transform = 'scale(0.95)';
        setTimeout(() => (card.style.transform = ''), 150);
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

  // ========================================
  // DENOMINATION SELECTION
  // ========================================

  function initDenomSelection() {
    const grid = $('#denomGrid');
    if (!grid) return;

    const cards = grid.querySelectorAll('.denom-card');

    cards.forEach((card) => {
      card.addEventListener('click', () => {
        // Remove active from all
        cards.forEach((c) => c.classList.remove('active'));
        // Add active to clicked
        card.classList.add('active');
        // Update state
        state.value = parseInt(card.dataset.value, 10);
        // Update summary
        updateSummary();

        // Visual feedback
        card.style.transform = 'scale(0.95)';
        setTimeout(() => (card.style.transform = ''), 150);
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

  // ========================================
  // QUANTITY CONTROLS
  // ========================================

  function initQuantityControls() {
    const input = $('#inputQuantity');
    const btnMinus = $('#btnMinus');
    const btnPlus = $('#btnPlus');

    function setQuantity(val) {
      let qty = parseInt(val, 10);
      if (isNaN(qty)) qty = 1;
      qty = Math.max(CONFIG.MIN_QTY, Math.min(CONFIG.MAX_QTY, qty));
      state.quantity = qty;
      if (input) input.value = qty;
      updateSummary();
    }

    btnMinus?.addEventListener('click', () => {
      setQuantity(state.quantity - 1);
    });

    btnPlus?.addEventListener('click', () => {
      setQuantity(state.quantity + 1);
    });

    input?.addEventListener('input', () => {
      setQuantity(input.value);
    });

    input?.addEventListener('blur', () => {
      setQuantity(input.value);
    });

    // Quick quantity buttons (long press for fast increment)
    let intervalId = null;

    [btnMinus, btnPlus].forEach((btn) => {
      if (!btn) return;

      btn.addEventListener('mousedown', () => {
        intervalId = setInterval(() => {
          if (btn === btnPlus) setQuantity(state.quantity + 1);
          else setQuantity(state.quantity - 1);
        }, 100);
      });

      btn.addEventListener('mouseup', () => clearInterval(intervalId));
      btn.addEventListener('mouseleave', () => clearInterval(intervalId));
    });
  }

  // ========================================
  // PIN TOGGLE
  // ========================================

  function initPinToggle() {
    const btn = $('#btnTogglePin');
    const input = $('#inputPin');
    const icon = $('#iconTogglePin');

    if (!btn || !input || !icon) return;

    btn.addEventListener('click', () => {
      if (input.type === 'password') {
        input.type = 'text';
        icon.className = 'bi bi-eye-slash';
      } else {
        input.type = 'password';
        icon.className = 'bi bi-eye';
      }
    });
  }

  // ========================================
  // UPDATE ORDER SUMMARY
  // ========================================

  function updateSummary() {
    const subtotal = state.value * state.quantity;
    const discount = (Math.round(state.value * CONFIG.DISCOUNT_PERCENT) * state.quantity) / 100;
    const total = subtotal - discount;

    const networkInfo = NETWORKS[state.network] || { name: state.network.toUpperCase() };

    // Update summary elements
    const elNetwork = $('#summaryNetwork');
    const elValue = $('#summaryValue');
    const elQty = $('#summaryQty');
    const elSubtotal = $('#summarySubtotal');
    const elDiscount = $('#summaryDiscount');
    const elTotal = $('#summaryTotal');
    const elBtnText = $('#btnPurchaseText');

    if (elNetwork) elNetwork.textContent = networkInfo.name;
    if (elValue) elValue.textContent = formatMoney(state.value);
    if (elQty) elQty.textContent = `${state.quantity} card(s)`;
    if (elSubtotal) elSubtotal.textContent = formatMoney(subtotal);
    if (elDiscount) elDiscount.textContent = `-${formatMoney(discount)}`;
    if (elTotal) elTotal.textContent = formatMoney(total);
    if (elBtnText) elBtnText.textContent = `Complete Purchase — ${formatMoney(total)}`;
  }

  // ========================================
  // PURCHASE HANDLER
  // ========================================

  function initPurchase() {
    const btn = $('#btnPurchase');
    btn?.addEventListener('click', handlePurchase);
  }

  async function handlePurchase() {
    if (state.isProcessing) return;

    // Get form values
    const pin = ($('#inputPin')?.value || '').trim();
    const email = ($('#inputEmail')?.value || '').trim();
    const business = ($('#inputBusiness')?.value || '').trim();
    const paper = $('#selectPaper')?.value || 'A4';
    const cardsPerPage = parseInt($('#selectCardsPerPage')?.value, 10) || 40;

    // Validate PIN
    if (!/^\d{4}$/.test(pin)) {
      showToast('Please enter a valid 4-digit wallet PIN', 'warning');
      $('#inputPin')?.focus();
      return;
    }

    // Validate email if provided
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Please enter a valid email address', 'warning');
      $('#inputEmail')?.focus();
      return;
    }

    // Get plan type
    const planType = PLAN_TYPES[state.network]?.[state.value] || null;

    // Calculate total for confirmation
    const subtotal = state.value * state.quantity;
    const discount = (Math.round(state.value * CONFIG.DISCOUNT_PERCENT) * state.quantity) / 100;
    const total = subtotal - discount;

    // Confirm purchase
    if (
      !confirm(
        `Purchase ${state.quantity} × ${formatMoney(state.value)} ${NETWORKS[state.network]?.name || state.network} ePINs for ${formatMoney(total)}?`,
      )
    ) {
      return;
    }

    // Show loading state
    state.isProcessing = true;
    const btn = $('#btnPurchase');
    setButtonLoading(btn, true, 'Processing...');

    try {
      const intent = JSON.stringify([state.network, state.value, state.quantity, business, email]);
      if (state.intent !== intent) {
        state.intent = intent;
        state.requestId = crypto.randomUUID();
      }
      const requestBody = {
        request_id: state.requestId,
        quoted_rate: CONFIG.DISCOUNT_PERCENT,
        service_id: state.network,
        value: state.value,
        plan_type: planType,
        quantity: state.quantity,
        pin: pin,
        business_name: business || undefined,
        layout: paper,
        pins_per_sheet: cardsPerPage,
      };

      if (email) requestBody.email = email;

      const res = await fetch('/api/epins/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(requestBody),
      });

      const data = await res.json();

      if (data?.success && data.trx?.status === 'success') {
        state.intent = null;
        const qty = data.trx?.quantity || state.quantity;
        let msg = `Successfully purchased ${qty} ePINs! 🎉`;
        if (email)
          msg += data.emailed
            ? ' PDF accepted for email delivery.'
            : ' Email not confirmed. Retrieve your cards from history.';

        showToast(msg, 'success', 'Purchase Complete');

        // Clear PIN field
        $('#inputPin').value = '';

        // Refresh data
        loadHeader();
        loadOrders(10);

        // Confetti effect if available
        if (typeof Common !== 'undefined' && Common.confettiBurst) {
          Common.confettiBurst();
        }
      } else {
        if (res.status === 202) {
          loadOrders(10);
          loadHeader();
          $('#inputPin').value = '';
        }
        showToast(
          data?.msg || 'Check your history before retrying.',
          res.status === 202 ? 'warning' : 'error',
        );
      }
    } catch (err) {
      console.error('Purchase error:', err);
      showToast('Network error. Please check your connection.', 'error');
    } finally {
      state.isProcessing = false;
      setButtonLoading(btn, false);
    }
  }

  // ========================================
  // ORDERS LIST
  // ========================================

  function initOrdersList() {
    const btnRefresh = $('#btnRefreshOrders');
    const btnLoadAll = $('#btnLoadAll');

    btnRefresh?.addEventListener('click', () => {
      loadOrders(10);
      showToast('Orders refreshed', 'info');
    });

    btnLoadAll?.addEventListener('click', () => {
      loadOrders(100);
    });

    // Initial load
    loadOrders(10);

    // Auto-refresh when tab becomes visible
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        loadOrders(10);
        loadHeader();
      }
    });
  }

  async function loadOrders(limit = 10) {
    const container = $('#ordersContainer');
    const countEl = $('#ordersCount');
    if (!container) return;

    container.innerHTML = `
      <div class="empty-state">
        <div class="spinner-border text-primary mb-3"></div>
        <p>Loading your orders...</p>
      </div>
    `;

    try {
      const res = await fetch(`/api/epins/transactions?limit=${limit}`, { credentials: 'include' });
      const data = await res.json();

      if (!data?.success) {
        throw new Error(data?.msg || 'Failed to load orders');
      }

      const orders = data.transactions || [];

      if (countEl) countEl.textContent = orders.length;

      if (orders.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon"><i class="bi bi-inbox"></i></div>
            <h4>No ePIN Orders Yet</h4>
            <p>Your purchased ePINs will appear here</p>
          </div>
        `;
        return;
      }

      container.innerHTML = orders.map((tx) => renderOrderCard(tx)).join('');

      // Attach click handlers
      container.querySelectorAll('.order-view-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const requestId = btn.dataset.requestId;
          openModal(requestId);
        });
      });

      container.querySelectorAll('.order-card').forEach((card) => {
        card.addEventListener('click', () => {
          const requestId = card.dataset.requestId;
          const status = card.dataset.status;
          if (status === 'success') {
            openModal(requestId);
          }
        });
      });
    } catch (err) {
      console.error('Load orders error:', err);
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon"><i class="bi bi-exclamation-triangle"></i></div>
          <h4>Failed to Load Orders</h4>
          <p>${escapeHtml(err.message)}</p>
        </div>
      `;
    }
  }

  function renderOrderCard(tx) {
    const networkKey = (tx.service_id || 'mtn').toLowerCase();
    const networkInfo = NETWORKS[networkKey] || {
      name: networkKey.toUpperCase(),
      icon: '?',
      class: 'mtn',
    };
    const networkClass = networkInfo.class;

    const status = (tx.status || 'unknown').toLowerCase();
    const statusClass = getStatusClass(status);
    const isSuccess = status === 'success';

    return `
      <div class="order-card" data-request-id="${tx.request_id}" data-status="${status}">
        <div class="order-card-header">
          <div class="order-card-info">
            <div class="order-network-badge ${networkClass}">${networkInfo.icon}</div>
            <div class="order-details">
              <h4>${escapeHtml(tx.product || `${networkInfo.name} Recharge Card`)}</h4>
              <p><i class="bi bi-clock me-1"></i>${formatTimeAgo(tx.created_at)}</p>
            </div>
          </div>
          <span class="order-status ${statusClass}">${status.toUpperCase()}</span>
        </div>
        <div class="order-card-footer">
          <div class="order-meta">
            <span><i class="bi bi-tag me-1"></i>${formatMoney(tx.value)} × ${tx.quantity || 1}</span>
          </div>
          <div data-ui="sb264e9d1">
            <span class="order-amount">${formatMoney(tx.amount_charged)}</span>
            <div class="order-actions">
              <button type="button" class="order-action-btn view order-view-btn"
                      data-request-id="${tx.request_id}"
                      ${isSuccess ? '' : 'disabled'}>
                <i class="bi bi-eye"></i> View
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function getStatusClass(status) {
    const s = status.toLowerCase();
    if (s === 'success') return 'success';
    if (s === 'pending' || s === 'processing') return 'pending';
    if (s === 'refunded') return 'refunded';
    return 'failed';
  }

  // ========================================
  // MODAL CONTROLLER
  // ========================================

  function initModal() {
    const modal = $('#epinModal');
    const btnClose = $('#btnCloseModal');
    const btnRevealAll = $('#btnRevealAll');
    const btnDownload = $('#btnDownloadPdf');
    const btnEmail = $('#btnSendEmail');
    const btnPrev = $('#btnPrevPage');
    const btnNext = $('#btnNextPage');

    // Close handlers
    btnClose?.addEventListener('click', closeModal);

    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeModal();
    });

    // Action handlers
    btnRevealAll?.addEventListener('click', handleRevealAll);
    btnDownload?.addEventListener('click', handleDownloadPdf);
    btnEmail?.addEventListener('click', handleEmailPdf);

    // Pagination
    btnPrev?.addEventListener('click', () => {
      if (state.modalPage > 1) {
        state.modalPage--;
        renderPins();
      }
    });

    btnNext?.addEventListener('click', () => {
      const totalPages = Math.ceil(state.modalVouchers.length / CONFIG.PINS_PER_PAGE);
      if (state.modalPage < totalPages) {
        state.modalPage++;
        renderPins();
      }
    });
  }

  async function openModal(requestId) {
    const modal = $('#epinModal');
    if (!modal) return;

    // Reset state
    state.modalRequestId = requestId;
    state.modalVouchers = [];
    state.modalRevealed = {};
    state.modalPage = 1;
    state.modalOrderInfo = null;

    // Show modal
    modal.classList.add('show');
    document.body.style.overflow = 'hidden';

    // Show loading
    const container = $('#pinsContainer');
    if (container) {
      container.innerHTML = `
        <div class="empty-state" data-ui="sa66f410a">
          <div class="spinner-border text-primary mb-3"></div>
          <p>Loading ePINs...</p>
        </div>
      `;
    }

    try {
      const res = await fetch(`/api/epins/request/${encodeURIComponent(requestId)}`, {
        credentials: 'include',
      });
      const data = await res.json();

      if (!data?.success) {
        throw new Error(data?.msg || 'Failed to load ePINs');
      }

      const head = data.head;
      state.modalVouchers = data.vouchers || [];
      state.modalOrderInfo = head;

      // Update modal header
      const titleEl = $('#modalTitle');
      const subEl = $('#modalSubtitle');
      const networkEl = $('#modalNetwork');
      const valueEl = $('#modalCardValue');
      const totalEl = $('#modalTotalPins');
      const dateEl = $('#modalOrderDate');

      const networkInfo = NETWORKS[head.service_id?.toLowerCase()] || { name: head.service_id };

      if (titleEl) titleEl.textContent = head.product || `${networkInfo.name} ePINs`;
      if (subEl) subEl.textContent = `Order #${requestId.substring(0, 12)}...`;
      if (networkEl) networkEl.textContent = networkInfo.name;
      if (valueEl) valueEl.textContent = formatMoney(head.value);
      if (totalEl) totalEl.textContent = state.modalVouchers.length;
      if (dateEl) dateEl.textContent = formatDate(head.created_at);

      // Render pins
      renderPins();
    } catch (err) {
      console.error('Modal load error:', err);
      if (container) {
        container.innerHTML = `
          <div class="empty-state" data-ui="sa66f410a">
            <div class="empty-state-icon"><i class="bi bi-exclamation-triangle"></i></div>
            <h4>Failed to Load</h4>
            <p>${escapeHtml(err.message)}</p>
          </div>
        `;
      }
    }
  }

  function closeModal() {
    const modal = $('#epinModal');
    if (modal) {
      modal.classList.remove('show');
      document.body.style.overflow = '';
    }

    state.modalRequestId = null;
    state.modalVouchers = [];
    state.modalRevealed = {};
    state.modalOrderInfo = null;
  }

  function renderPins() {
    const container = $('#pinsContainer');
    if (!container) return;

    const vouchers = state.modalVouchers;
    const perPage = CONFIG.PINS_PER_PAGE;
    const start = (state.modalPage - 1) * perPage;
    const end = Math.min(start + perPage, vouchers.length);
    const pageVouchers = vouchers.slice(start, end);

    if (pageVouchers.length === 0) {
      container.innerHTML = `
        <div class="empty-state" data-ui="sa66f410a">
          <div class="empty-state-icon"><i class="bi bi-ticket"></i></div>
          <h4>No ePINs Found</h4>
          <p>This order has no ePINs</p>
        </div>
      `;
      updatePagination();
      return;
    }

    const networkKey = state.modalOrderInfo?.service_id?.toLowerCase() || 'mtn';
    const networkInfo = NETWORKS[networkKey] || { name: 'Network', class: 'mtn' };

    container.innerHTML = pageVouchers
      .map((v, i) => {
        const idx = start + i + 1;
        const revealedPin = state.modalRevealed[v.id];
        const pinDisplay = revealedPin || '••••••••••••••••';
        const isHidden = !revealedPin;

        return `
        <div class="pin-card" data-voucher-id="${v.id}">
          <div class="pin-card-header">
            <span class="pin-index">#${idx}</span>
            <span class="pin-network ${networkInfo.class}">${networkInfo.name}</span>
          </div>
          <div class="pin-number-box">
            <div class="pin-number ${isHidden ? 'hidden' : ''}">${pinDisplay}</div>
          </div>
          <div class="pin-value">${formatMoney(state.modalOrderInfo?.value || 0)}</div>
          <div class="pin-actions">
            <button type="button" class="pin-action-btn reveal btn-reveal" data-voucher-id="${v.id}" ${revealedPin ? 'disabled' : ''}>
              <i class="bi bi-eye"></i> ${revealedPin ? 'Revealed' : 'Reveal'}
            </button>
            <button type="button" class="pin-action-btn copy btn-copy" data-voucher-id="${v.id}" ${revealedPin ? '' : 'disabled'}>
              <i class="bi bi-clipboard"></i> Copy
            </button>
          </div>
        </div>
      `;
      })
      .join('');

    // Attach handlers
    container.querySelectorAll('.btn-reveal').forEach((btn) => {
      btn.addEventListener('click', () => {
        revealSinglePin(btn.dataset.voucherId);
      });
    });

    container.querySelectorAll('.btn-copy').forEach((btn) => {
      btn.addEventListener('click', () => {
        copySinglePin(btn.dataset.voucherId);
      });
    });

    updatePagination();
  }

  function updatePagination() {
    const total = state.modalVouchers.length;
    const perPage = CONFIG.PINS_PER_PAGE;
    const totalPages = Math.ceil(total / perPage);
    const start = (state.modalPage - 1) * perPage + 1;
    const end = Math.min(state.modalPage * perPage, total);

    const infoEl = $('#paginationInfo');
    const prevBtn = $('#btnPrevPage');
    const nextBtn = $('#btnNextPage');

    if (infoEl) infoEl.textContent = `Showing ${start}-${end} of ${total}`;
    if (prevBtn) prevBtn.disabled = state.modalPage <= 1;
    if (nextBtn) nextBtn.disabled = state.modalPage >= totalPages;
  }

  // ========================================
  // PIN REVEAL & COPY
  // ========================================

  async function revealSinglePin(voucherId) {
    const pin = prompt('Enter your 4-digit wallet PIN to reveal:');
    if (!pin || !/^\d{4}$/.test(pin)) {
      if (pin !== null) showToast('Invalid PIN format', 'warning');
      return;
    }

    try {
      const res = await fetch('/api/epins/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ voucher_id: parseInt(voucherId, 10), pin }),
      });

      const data = await res.json();

      if (data?.success) {
        state.modalRevealed[voucherId] = data.pin;
        renderPins();
        showToast('PIN revealed!', 'success');
      } else {
        showToast(data?.msg || 'Failed to reveal PIN', 'error');
      }
    } catch (err) {
      console.error('Reveal error:', err);
      showToast('Network error', 'error');
    }
  }

  function copySinglePin(voucherId) {
    const pin = state.modalRevealed[voucherId];
    if (!pin) {
      showToast('Reveal PIN first', 'warning');
      return;
    }
    copyToClipboard(pin, 'PIN copied!');
  }

  async function handleRevealAll() {
    const pinInput = $('#modalPinInput');
    const pin = pinInput?.value.trim() || '';

    if (!/^\d{4}$/.test(pin)) {
      showToast('Enter your 4-digit PIN in the toolbar', 'warning');
      pinInput?.focus();
      return;
    }

    const btn = $('#btnRevealAll');
    setButtonLoading(btn, true, 'Revealing...');

    // Get vouchers not yet revealed
    const toReveal = state.modalVouchers.filter((v) => !state.modalRevealed[v.id]);
    let revealed = 0;

    for (const v of toReveal) {
      try {
        const res = await fetch('/api/epins/reveal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ voucher_id: v.id, pin }),
        });

        const data = await res.json();
        if (data?.success) {
          state.modalRevealed[v.id] = data.pin;
          revealed++;
        }
      } catch (err) {
        console.error('Reveal error for voucher', v.id, err);
      }
    }

    renderPins();
    showToast(
      `Revealed ${revealed} of ${toReveal.length} PINs`,
      revealed === toReveal.length ? 'success' : 'warning',
    );
    setButtonLoading(btn, false);
  }

  // ========================================
  // PDF DOWNLOAD & EMAIL
  // ========================================

  async function handleDownloadPdf() {
    const pinInput = $('#modalPinInput');
    const pin = pinInput?.value.trim() || '';

    if (!/^\d{4}$/.test(pin)) {
      showToast('Enter your 4-digit PIN in the toolbar', 'warning');
      pinInput?.focus();
      return;
    }

    const paper = $('#modalPaperSelect')?.value || 'A4';
    const perPage = parseInt($('#modalCardsSelect')?.value, 10) || 40;

    const btn = $('#btnDownloadPdf');
    setButtonLoading(btn, true, 'Generating...');

    try {
      const res = await fetch('/api/epins/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          request_id: state.modalRequestId,
          layout: paper,
          per_sheet: perPage,
          pin,
        }),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.msg || 'Download failed');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `epins_${state.modalRequestId.substring(0, 8)}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showToast('PDF downloaded!', 'success');
    } catch (err) {
      console.error('Download error:', err);
      showToast(err.message || 'Download failed', 'error');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  async function handleEmailPdf() {
    const pinInput = $('#modalPinInput');
    const pin = pinInput?.value.trim() || '';

    if (!/^\d{4}$/.test(pin)) {
      showToast('Enter your 4-digit PIN in the toolbar', 'warning');
      pinInput?.focus();
      return;
    }

    const email = prompt('Enter email address (leave blank to use your account email):');
    if (email !== null && email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Invalid email address', 'warning');
      return;
    }

    if (email === null) return; // Cancelled

    const paper = $('#modalPaperSelect')?.value || 'A4';
    const perPage = parseInt($('#modalCardsSelect')?.value, 10) || 40;

    const btn = $('#btnSendEmail');
    setButtonLoading(btn, true, 'Sending...');

    try {
      const res = await fetch('/api/epins/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          request_id: state.modalRequestId,
          layout: paper,
          per_sheet: perPage,
          pin,
          to: email || undefined,
        }),
      });

      const data = await res.json();

      if (data?.success) {
        showToast('Email sent successfully!', 'success');
      } else {
        showToast(data?.msg || 'Failed to send email', 'error');
      }
    } catch (err) {
      console.error('Email error:', err);
      showToast('Network error', 'error');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  // ========================================
  // INITIALIZE
  // ========================================

  async function initialize() {
    try {
      const result = await fetch('/api/epins/config', { cache: 'no-store' });
      const { rate } = await result.json();
      if (!Number.isFinite(rate)) throw Error();
      CONFIG.DISCOUNT_PERCENT = rate;
      document.querySelector('#pinRate').textContent = `${rate}% discount on all denominations`;
      document.querySelectorAll('.denom-card').forEach((card) => {
        const face = Number(card.dataset.value),
          save = Math.round(face * rate) / 100;
        card.querySelector('.denom-price').textContent = 'Pay ' + formatMoney(face - save);
        card.querySelector('.denom-discount').textContent = 'Save ' + formatMoney(save);
      });
    } catch {
      document.querySelector('#pinRate').textContent = 'Prices unavailable. Reload before buying.';
      document.querySelector('#btnPurchase').disabled = true;
      initOrdersList();
      initModal();
      return;
    }
    console.log('Initializing ePINs page...');

    // Load data
    loadHeader();

    // Initialize components
    initNetworkSelection();
    initDenomSelection();
    initQuantityControls();
    initPinToggle();
    initPurchase();
    initOrdersList();
    initModal();

    // Initial summary
    updateSummary();

    // Load offcanvas if Common is available
    if (typeof Common !== 'undefined') {
      Common.greet?.();
      Common.loadOffcanvas?.();
    }

    console.log('ePINs page initialized successfully');
  }

  // Run when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }
})();
