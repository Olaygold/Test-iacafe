
document.addEventListener('DOMContentLoaded', async () => {
  // Shared init
  Common.greet();
  await Common.loadOffcanvas();
  await Common.loadDashboardPieces();

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => r.querySelectorAll(s);

  // Elements
  const cardsGrid = $('#cardsGrid');
  const pageInfo = $('#pageInfo');
  const prevBtn = $('#prevBtn');
  const nextBtn = $('#nextBtn');
  const emptyState = $('#emptyState');
  const paginationWrapper = $('#paginationWrapper');
  const searchInput = $('#searchInput');
  const searchWrapper = $('#searchWrapper');

  // Stats elements

  // Receipt modal bits
  const txModal = new bootstrap.Modal($('#txModal'));
  const emailModal = new bootstrap.Modal($('#emailModal'));
  const receiptArea = $('#receiptArea');
  const resellerToggle = $('#resellerToggle');
  const hideBalancesToggle = $('#hideBalancesToggle');

  // Receipt elements
  const receiptLogo = $('#receiptLogo');
  const receiptStatus = $('#receiptStatus');
  const receiptAmount = $('#receiptAmount');
  const receiptDetails = $('#receiptDetails');

  let selectedTx = null;
  let total = 0;
  let hasMore = false;

  // Filters
  const filters = {
    q: '', type: '', status: '', provider: '',
    limit: 10, from: '', to: '', sortBy: 'created_at', order: 'desc',
    page: 1
  };

  // Utils
  const money = n => '₦' + Number(n || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const escapeHtml = s => String(s || '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));

  // Normalize status - handles all variations, case-insensitive, with/without hyphens
  const normalizeStatus = (s) => {
    if (!s) return 'unknown';
    const status = String(s).toLowerCase().trim().replace(/[\s_]/g, '-');

    // Map variations to standard statuses
    const statusMap = {
      // Success variations
      'success': 'success',
      'successful': 'success',
      'succeed': 'success',
      'completed': 'completed',
      'complete': 'completed',
      'done': 'success',
      'delivered': 'success',

      // Success API variations
      'completed-api': 'completed-api',
      'completedapi': 'completed-api',
      'success-api': 'completed-api',
      'successapi': 'completed-api',

      // Pending variations
      'pending': 'pending',
      'awaiting': 'pending',
      'waiting': 'pending',
      'queued': 'pending',
      'initiated': 'pending',

      // Processing variations
      'processing': 'processing',
      'process': 'processing',
      'in-progress': 'processing',
      'inprogress': 'processing',

      // Processing API variations
      'processing-api': 'processing-api',
      'processingapi': 'processing-api',

      // Failed variations
      'failed': 'failed',
      'fail': 'failed',
      'failure': 'failed',
      'error': 'failed',
      'rejected': 'failed',
      'declined': 'failed',
      'cancelled': 'failed',
      'canceled': 'failed',

      // Refunded variations
      'refunded': 'refunded',
      'refund': 'refunded',
      'reversed': 'refunded',
      'reversal': 'refunded',

      // Refunded API variations
      'refunded-api': 'refunded-api',
      'refundedapi': 'refunded-api',
      'refund-api': 'refunded-api',
      'refundapi': 'refunded-api',
      'reversed-api': 'refunded-api',
      'reversedapi': 'refunded-api'
    };

    return statusMap[status] || status;
  };

  // Get status class for CSS
  const statusClass = (s) => {
    const normalized = normalizeStatus(s);

    // Group similar statuses
    if (['success', 'successful', 'completed', 'completed-api'].includes(normalized)) {
      return normalized === 'completed-api' ? 'completed-api' : 'success';
    }
    if (['pending', 'processing', 'awaiting'].includes(normalized)) {
      return 'pending';
    }
    if (normalized === 'processing-api') {
      return 'processing-api';
    }
    if (['refunded', 'reversed'].includes(normalized)) {
      return 'refunded';
    }
    if (normalized === 'refunded-api') {
      return 'refunded-api';
    }
    if (['failed', 'error', 'rejected', 'declined', 'cancelled'].includes(normalized)) {
      return 'failed';
    }

    return 'pending'; // Default
  };

  // Status configurations for display
  const statusConfig = {
    'success': {
      icon: 'bi-check-circle-fill',
      text: 'Successful',
      class: 'success'
    },
    'completed': {
      icon: 'bi-check-circle-fill',
      text: 'Completed',
      class: 'success'
    },
    'completed-api': {
      icon: 'bi-check2-all',
      text: 'Completed (API)',
      class: 'completed-api'
    },
    'pending': {
      icon: 'bi-clock-fill',
      text: 'Pending',
      class: 'pending'
    },
    'processing': {
      icon: 'bi-hourglass-split',
      text: 'Processing',
      class: 'pending'
    },
    'processing-api': {
      icon: 'bi-arrow-repeat',
      text: 'Processing (API)',
      class: 'processing-api'
    },
    'failed': {
      icon: 'bi-x-circle-fill',
      text: 'Failed',
      class: 'failed'
    },
    'refunded': {
      icon: 'bi-arrow-counterclockwise',
      text: 'Refunded',
      class: 'refunded'
    },
    'refunded-api': {
      icon: 'bi-arrow-left-right',
      text: 'Refunded (API)',
      class: 'refunded-api'
    },
    'unknown': {
      icon: 'bi-question-circle',
      text: 'Unknown',
      class: 'pending'
    }
  };

  // Get config for a status
  const getStatusConfig = (s) => {
    const normalized = normalizeStatus(s);
    return statusConfig[normalized] || statusConfig['unknown'];
  };

  const typeIcon = t => {
    switch ((t || '').toLowerCase()) {
      case 'data': return 'bi-wifi';
      case 'airtime': return 'bi-phone-fill';
      case 'electricity': return 'bi-lightning-charge-fill';
      case 'tv': return 'bi-tv-fill';
      case 'epin': return 'bi-upc-scan';
      case 'fund': return 'bi-wallet2';
      case 'withdrawal': return 'bi-cash-stack';
      case 'spin': return 'bi-gift-fill';
      default: return 'bi-receipt';
    }
  };

  const typeLabel = t => {
    const labels = {
      'data': 'Data Purchase',
      'airtime': 'Airtime Purchase',
      'electricity': 'Electricity Bill',
      'tv': 'TV Subscription',
      'epin': 'Recharge PINs', 'exampin': 'Exam PINs',
      'fund': 'Wallet Funding',
      'withdrawal': 'Withdrawal',
      'giveaway_reserve':'Giveaway reservation','giveaway_return':'Unused prize returned','ticket_purchase':'Event tickets','ticket_earning':'Ticket sale','referral_withdrawal':'Referral reward','spin': 'Spin & Win','deposit':'Wallet funding','transfer_in':'Money received','transfer_out':'Money sent','transfer_external':'External transfer','airtime_cash':'Airtime to cash'
    };
    return labels[(t || '').toLowerCase()] || 'Transaction';
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const options = { month: 'short', day: 'numeric', year: 'numeric' };
    const timeOptions = { hour: 'numeric', minute: '2-digit', hour12: true };
    return date.toLocaleDateString('en-US', options) + ' • ' + date.toLocaleTimeString('en-US', timeOptions);
  };

  const formatShortDate = (dateStr) => {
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
  };

  async function fetchJSON(url, opts = {}) {
    const res = await fetch(url, { credentials: 'include', ...opts });
    const ct = res.headers.get('content-type') || '';
    const json = ct.includes('application/json') ? await res.json() : {};
    if (!res.ok || json.success === false) throw new Error(json.message || json.msg || 'Request failed');
    return json;
  }

  function setSkeletons() {
    cardsGrid.innerHTML = '';
    emptyState?.classList.add('hidden');
    paginationWrapper?.classList.remove('hidden');

    for (let i = 0; i < 5; i++) {
      const skeleton = document.createElement('div');
      skeleton.className = 'tx-skeleton';
      skeleton.innerHTML = `
        <div class="skeleton-icon"></div>
        <div class="skeleton-lines">
          <div class="skeleton-line"></div>
          <div class="skeleton-line"></div>
        </div>
        <div class="skeleton-amount"></div>
      `;
      cardsGrid.appendChild(skeleton);
    }
  }

  let loadingVersion=0;
  const day = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Africa/Lagos'});
  const clock = new Intl.DateTimeFormat('en-NG',{hour:'2-digit',minute:'2-digit',timeZone:'Africa/Lagos'});
  function renderCards(rows = []) {
    cardsGrid.replaceChildren();
    emptyState?.classList.toggle('hidden',rows.length>0);
    paginationWrapper?.classList.toggle('hidden',!rows.length);
    $('#historyCount').textContent=total.toLocaleString()+(total===1?' result':' results');
    const today=day.format(Date.now()),yesterday=day.format(Date.now()-86400000);
    let previous='';
    for(const tx of rows){
      const date=new Date(tx.created_at), valid=Number.isFinite(date.getTime());
      const key=valid?day.format(date):'Other';
      if(previous!==key && filters.sortBy==='created_at'){
        const label=document.createElement('h3');label.className='tx-day';label.textContent=key===today?'Today':key===yesterday?'Yesterday':key;cardsGrid.append(label);previous=key;
      }
      const type=String(tx.type||'').toLowerCase(),status=statusClass(tx.status),config=getStatusConfig(tx.status);
      const incoming=['giveaway_return','ticket_earning','referral_withdrawal','fund','deposit','wallet_funding','transfer_in','refund','credit'].includes(type);
      const credit=incoming||status.startsWith('refund');
      const isFinal=status==='success'||status==='completed-api';
      const icon=type.startsWith('transfer')?(incoming?'bi-arrow-down-left':'bi-arrow-up-right'):typeIcon(type);
      const label=typeLabel(type)==='Transaction'?(type.replace(/[_-]/g,' ')||'Transaction'):typeLabel(type);
      const desc=[tx.product||tx.service_id,tx.phone||tx.customer_id].filter(Boolean).join(' · ');const ref=tx.transaction_ref||tx.request_id||tx.reference;
      const amount=tx.amount_charged==null||tx.amount_charged===''?tx.amount:tx.amount_charged;
      const card=document.createElement('button');card.type='button';card.className='ledger-item';
      const tint=type==='data'?'blue':type==='electricity'?'amber':type.startsWith('transfer')?'purple':'mint';
      card.innerHTML=`<span class="ledger-icon ${tint}"><i class="bi ${icon}"></i></span>
        <span class="ledger-detail"><strong>${escapeHtml(label)}</strong><small>${valid?(filters.sortBy==='created_at'?clock.format(date):formatDate(date)):''}${desc?' · '+escapeHtml(String(desc)):''}</small>${ref?`<small class="ledger-ref">${escapeHtml(String(ref))}</small>`:''}</span>
        <span class="ledger-sum"><strong class="${credit&&isFinal?'incoming':''}">${isFinal?(credit?'+':'−'):''}${amount==null?'—':money(amount)}</strong>
        <small class="result-${status}">${escapeHtml(config.text)}</small></span><i class="bi bi-chevron-right"></i>`;
      card.addEventListener('click',()=>openDetails(tx.id));cardsGrid.append(card);
    }
  }

  async function loadList() {
    const version=++loadingVersion; $('#historyCount').textContent='Loading…';setSkeletons();
    try {
      const qs = new URLSearchParams({
        q: filters.q,
        type: filters.type,
        status: filters.status,
        provider: filters.provider,
        date_from: filters.from,
        date_to: filters.to,
        sortBy: filters.sortBy,
        order: filters.order,
        page: String(filters.page),
        limit: String(filters.limit)
      }).toString();

      const j = await fetchJSON('/api/transactions/list?' + qs);
      if(version!==loadingVersion)return;const rows = j.data || [];
      total = j.total || rows.length;
      hasMore = !!j.hasMore;

      // Update stats


      // Render cards
      renderCards(rows);

      // Update pagination info
      const start = ((j.page || filters.page) - 1) * filters.limit + 1;
      const end = Math.min(start + rows.length - 1, total);

      if (pageInfo) {
        pageInfo.innerHTML = `Showing <strong>${rows.length > 0 ? start : 0}-${end}</strong> of <strong>${total}</strong> transactions`;
      }

      if (prevBtn) prevBtn.disabled = (j.page || filters.page) <= 1;
      if (nextBtn) nextBtn.disabled = !hasMore;

    } catch (e) {
      if(version!==loadingVersion)return;$('#historyCount').textContent='';
      cardsGrid.innerHTML = `
        <div class="glass p-4 text-center">
          <i class="bi bi-exclamation-triangle text-warning fs-1 mb-3 d-block"></i>
          <h5>Failed to load transactions</h5>
          <p class="small-muted mb-3">${escapeHtml(e.message)}</p>
          <button class="btn btn-brand ripple btn-sm" onclick="location.reload()">
            <i class="bi bi-arrow-clockwise me-1"></i> Retry
          </button>
        </div>
      `;
      paginationWrapper?.classList.add('hidden');
    }
  }

  // Search functionality
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      const val=searchInput.value.trim();$('#f_q').value=val;

      if (searchWrapper) {
        searchWrapper.classList.toggle('has-value', val.length > 0);
      }

      clearTimeout(window.__searchDebounce);
      window.__searchDebounce = setTimeout(() => {
        filters.q = val;
        filters.page = 1;
        loadList();
      }, 400);
    });
  }

  // Clear search function (global for onclick)
  window.clearSearch = function() {
    if (searchInput) {
      searchInput.value = '';
      searchWrapper?.classList.remove('has-value');
      filters.q = '';
      filters.page = 1;
      loadList();
      searchInput.focus();
    }
  };

  // Quick filter chips
  $$('.filter-chip').forEach(chip => {
    chip.addEventListener('click', function() {
      $$('.filter-chip').forEach(c => c.classList.remove('active'));
      this.classList.add('active');

      const filter = this.dataset.filter;
      filters.type = filter === 'all' ? '' : filter;
      filters.page = 1;

      // Also update the drawer select
      const typeSelect = $('#f_type');
      if (typeSelect) typeSelect.value = filters.type;

      loadList();
    });
  });

  // Filters from drawer
  function applyFiltersFromDrawer() {clearTimeout(window.__searchDebounce);
    filters.q = $('#f_q')?.value.trim() || '';
    filters.type = $('#f_type')?.value || '';
    filters.status = $('#f_status')?.value || '';
    filters.provider = $('#f_provider')?.value || '';
    filters.limit = Number($('#f_limit')?.value || 10);
    filters.from = $('#f_from')?.value || '';
    filters.to = $('#f_to')?.value || '';
    filters.sortBy = $('#f_sort')?.value || 'created_at';
    filters.order = $('#f_order')?.value || 'desc';
    filters.page = 1;

    // Update search input to match
    if (searchInput && filters.q) {
      searchInput.value = filters.q;
      searchWrapper?.classList.add('has-value');
    }

    // Update active chip
    $$('.filter-chip').forEach(c => {
      c.classList.toggle('active',
        (filters.type === '' && c.dataset.filter === 'all') ||
        c.dataset.filter === filters.type
      );
    });

    // Close drawer
    const filtersDrawer = bootstrap.Offcanvas.getInstance($('#filtersDrawer'));
    filtersDrawer?.hide();

    loadList();
  }

  function resetFilters() {
    ['f_q','f_type','f_status','f_provider','f_from','f_to'].forEach(id => {
      const el = $('#' + id);
      if (el) el.value = '';
    });

    const limitEl = $('#f_limit');
    const sortEl = $('#f_sort');
    const orderEl = $('#f_order');

    if (limitEl) limitEl.value = '10';
    if (sortEl) sortEl.value = 'created_at';
    if (orderEl) orderEl.value = 'desc';

    // Clear search
    if (searchInput) {
      searchInput.value = '';
      searchWrapper?.classList.remove('has-value');
    }

    // Reset chips
    $$('.filter-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.filter === 'all');
    });

    applyFiltersFromDrawer();
  }

  $('#applyFilters')?.addEventListener('click', applyFiltersFromDrawer);
  $('#clearHistory')?.addEventListener('click',resetFilters);
  $('#resetFilters')?.addEventListener('click', resetFilters);

  // Pager
  prevBtn?.addEventListener('click', () => {
    if (filters.page > 1) {
      filters.page--;
      loadList();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  nextBtn?.addEventListener('click', () => {
    filters.page++;
    loadList();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Copy UID from offcanvas (delegation)
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = $('#userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try {
        await navigator.clipboard.writeText(uid);
        Common.toast('UID copied');
      } catch {
        Common.toast('Could not copy');
      }
    }
  });

  // Details / Receipt
  let detailVersion=0;
  async function openDetails(id) {
    const version=++detailVersion;$('#paymentNotice').replaceChildren();
    selectedTx = null;

    // Show loading state
    if (receiptStatus) receiptStatus.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
    if (receiptAmount) receiptAmount.textContent = '₦...';
    if (receiptDetails) {
      receiptDetails.innerHTML = `
        <div class="receipt-row">
          <span class="receipt-label">Loading...</span>
          <span class="receipt-value"><span class="spinner-border spinner-border-sm"></span></span>
        </div>
      `;
    }

    if (resellerToggle) resellerToggle.checked = false;
    if (hideBalancesToggle) hideBalancesToggle.checked = false;
    txModal.show();

    try {
      const j = await fetchJSON('/api/transactions/' + encodeURIComponent(id));
      if(version!==detailVersion)return;
      selectedTx = j.tx || j.data || j;
      renderReceipt();
    } catch (e) {
      if(version!==detailVersion)return;
      if (receiptDetails) {
        receiptDetails.innerHTML = `
          <div class="receipt-row" data-ui="s8b490ad8">
            <span class="receipt-label text-danger">Error</span>
            <span class="receipt-value text-danger">${escapeHtml(e.message)}</span>
          </div>
        `;
      }
      if (receiptStatus) {
        receiptStatus.className = 'receipt-status-badge failed';
        receiptStatus.innerHTML = '<i class="bi bi-x-circle-fill"></i><span>Error</span>';
      }
    }
  }

  function renderReceipt() {
    if (!selectedTx) return;

    const reseller = resellerToggle?.checked || false;
    const hideBal = hideBalancesToggle?.checked || false;
    const type = (selectedTx.type || '').toLowerCase();
    const config = getStatusConfig(selectedTx.status);

    // Update logo icon
    if (receiptLogo) {
      receiptLogo.innerHTML = `<i class="bi ${typeIcon(type)}"></i>`;
    }

    // Update status badge
    if (receiptStatus) {
      receiptStatus.className = `receipt-status-badge ${config.class}`;
      receiptStatus.innerHTML = `<i class="bi ${config.icon}"></i><span>${config.text}</span>`;
    }

    // Update amount
    if (receiptAmount) {
      receiptAmount.textContent = Atlas.money(selectedTx.amount_charged || selectedTx.amount);
    }

    // Build details rows
    const rows = [];

    const addRow = (label, value, options = {}) => {
      if (value === null || value === undefined || String(value).trim() === '') return;
      const displayValue = options.money ? money(value) : escapeHtml(String(value));
      const mono = options.mono ? 'mono' : '';
      rows.push(`
        <div class="receipt-row">
          <span class="receipt-label">${escapeHtml(label)}</span>
          <span class="receipt-value ${mono}">${displayValue}</span>
        </div>
      `);
    };

    // Core details
    addRow('Transaction ID', selectedTx.id, { mono: true });
    if(!reseller){addRow('Reference',selectedTx.transaction_ref);addRow('Provider reference',selectedTx.reference)}
    if (!reseller) addRow('Request ID', selectedTx.request_id, { mono: true });
    addRow('Type', typeLabel(selectedTx.type));
    addRow('Product', selectedTx.product || selectedTx.service);
    addRow('Recipient', selectedTx.phone || selectedTx.customer_id);

    if (selectedTx.customer_name) {
      addRow('Customer Name', selectedTx.customer_name);
    }

    if (selectedTx.package_name || selectedTx.variation_id) {
      addRow('Package', selectedTx.package_name || selectedTx.variation_id);
    }

    // Amount details
    addRow('Amount', selectedTx.amount, { money: true });
    if (selectedTx.discount) addRow('Discount', selectedTx.discount, { money: true });
    if (selectedTx.fee) addRow('Fee', selectedTx.fee, { money: true });
    addRow('Amount Charged', selectedTx.amount_charged, { money: true });

    // Balance (hide if toggle is on)
    if (!hideBal && !reseller) {
      if (selectedTx.balance_before !== undefined || selectedTx.balance_after !== undefined) {
        rows.push(`
          <div class="receipt-row">
            <span class="receipt-label">Balance</span>
            <span class="receipt-value">${Atlas.money(selectedTx.balance_before)} → ${Atlas.money(selectedTx.balance_after)}</span>
          </div>
        `);
      }
    }

    // Provider and date
    addRow('Provider', selectedTx.provider);
    addRow('Date & Time', formatDate(selectedTx.created_at));

    // Type-specific fields
    if (type === 'electricity') {
      addRow('Meter Number', selectedTx.customer_id || selectedTx.meter_number, { mono: true });
      if (selectedTx.token) addRow('Token', selectedTx.token, { mono: true });
      if (selectedTx.band) addRow('Band', selectedTx.band);
      if (selectedTx.units) addRow('Units', selectedTx.units);
    }

    if (type === 'epin') {
      addRow('Value', selectedTx.value, { money: true });
      addRow('Quantity', selectedTx.quantity);
    }

    if (type === 'tv') {
      addRow('Smart Card', selectedTx.customer_id || selectedTx.smartcard_number, { mono: true });
      if (selectedTx.subscription_type) addRow('Subscription', selectedTx.subscription_type);
    }

    // Message/response
    if (selectedTx.message && !['epin','exampin'].includes(type)) {
      addRow('Message', selectedTx.message);
    }

    // API Status indicator
    const normalizedStatus = normalizeStatus(selectedTx.status);
    if (normalizedStatus.includes('-api')) {
      rows.push(`
        <div class="receipt-row" data-ui="s70da6561">
          <span class="receipt-label" data-ui="s518b095c">
            <i class="bi bi-cloud-check me-1"></i> API Transaction
          </span>
          <span class="receipt-value" data-ui="s917e16f0">
            Processed via external API
          </span>
        </div>
      `);
    }

    const notice=$('#paymentNotice');notice.replaceChildren();
    const state=statusClass(selectedTx.status);
    if(state.startsWith('refund'))notice.append(Atlas.note('Refund recorded. Check your wallet history for the credit.','info'));
    else if(state==='failed')notice.append(Atlas.note('Payment failed. This status does not confirm a refund. Check your balance or contact support.','error'));
    else if(!['success','completed-api'].includes(state))notice.append(Atlas.note('Not confirmed. Check this payment again before retrying.','warning'));
    else if(['epin','exampin'].includes(type)&&!reseller)notice.append(Atlas.link('Check delivery in My PINs →','/exam#library'));
    // Render to details container
    if (receiptDetails) {
      receiptDetails.innerHTML = rows.join('');

      if (reseller) {
        receiptDetails.innerHTML += `
          <div class="receipt-row" data-ui="s14706205">
            <span class="receipt-label" data-ui="s5a2c8fae">
              <i class="bi bi-eye-slash me-1"></i> Reseller View
            </span>
            <span class="receipt-value" data-ui="sfd17cbe2">
              Internal IDs & balances hidden
            </span>
          </div>
        `;
      }
    }
  }

  resellerToggle?.addEventListener('change', renderReceipt);
  hideBalancesToggle?.addEventListener('change', renderReceipt);

  // Copy buttons
  $('#copyTxIdBtn')?.addEventListener('click', async () => {
    if (!selectedTx) return;
    try {
      await navigator.clipboard.writeText(String(selectedTx.id || ''));
      Common.toast('Transaction ID copied');
    } catch {
      Common.toast('Copy failed');
    }
  });

  $('#copyReqBtn')?.addEventListener('click', async () => {
    const rid = selectedTx?.request_id || selectedTx?.id || '';
    if (!rid) {
      Common.toast('No ID available');
      return;
    }
    try {
      await navigator.clipboard.writeText(String(rid));
      Common.toast('ID copied');
    } catch {
      Common.toast('Copy failed');
    }
  });

  // Email modal
  $('#emailBtn')?.addEventListener('click', () => {
    if (!selectedTx) return;
    $('#emailErr')?.classList.add('hidden');
    const emailTo = $('#emailTo');
    if (emailTo) emailTo.value = '';

    const includeEpins = $('#includeEpins');
    if(includeEpins){includeEpins.checked=false;includeEpins.onchange=()=>{$('#receiptPinBox').hidden=!includeEpins.checked;$('#receiptPin').value='';};includeEpins.onchange();}

    const bizName = $('#bizName');
    if (bizName) bizName.value = 'IA Café';

    const layout = $('#layout');
    if (layout) layout.value = 'A4';

    const pps = $('#pps');
    if (pps) pps.value = '10';

    const isEpin = (selectedTx.type || '').toLowerCase() === 'epin';
    $('#epinOptions')?.classList.toggle('hidden', !isEpin);

    emailModal.show();
  });

  $('#sendEmailBtn')?.addEventListener('click', async () => {
    if (!selectedTx) return;

    const err = $('#emailErr');
    const btn = $('#sendEmailBtn');
    const text = btn?.querySelector('.btn-text');
    const spin = btn?.querySelector('.spinner-border');

    err?.classList.add('hidden');
    if (btn) btn.disabled = true;
    if (text) text.textContent = 'Sending…';
    spin?.classList.remove('hidden');

    try {
      const payload = { email: $('#emailTo')?.value.trim() };

      if (!payload.email) {
        throw new Error('Please enter an email address');
      }

      if ((selectedTx.type || '').toLowerCase() === 'epin') {
        payload.include_epins = $('#includeEpins')?.checked;
        if(payload.include_epins){payload.pin=$('#receiptPin').value;$('#receiptPin').value='';if(!/^\d{4}$/.test(payload.pin))throw Error('Enter your four-digit PIN.');}
        payload.business_name = $('#bizName')?.value.trim();
        payload.layout = $('#layout')?.value;
        payload.pins_per_sheet = Number($('#pps')?.value);
      }

      const res = await fetch('/api/transactions/' + encodeURIComponent(selectedTx.id) + '/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });

      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.message || 'Failed to send');

      emailModal.hide();
      Common.toast(j.message || 'Receipt sent successfully!');
    } catch (e) {
      if (err) {
        err.textContent = e.message || 'Failed to send';
        err.classList.remove('hidden');
      }
    } finally {
      if (btn) btn.disabled = false;
      if (text) text.textContent = 'Send Receipt';
      spin?.classList.add('hidden');
    }
  });

  // Capture receipt for export
  async function captureReceiptCanvas() {
    const receiptBodyWrapper = $('.receipt-body-wrapper');
    const receiptHeader = $('.receipt-header');
    const receiptFooter = $('.receipt-footer');

    // Create temporary container
    const container = document.createElement('div');
    container.classList.add('export-canvas');

    // Clone header
    if (receiptHeader) {
      const headerClone = receiptHeader.cloneNode(true);
      // Remove close button from clone
      const closeBtn = headerClone.querySelector('.modal-close-btn');
      if (closeBtn) closeBtn.remove();
      container.appendChild(headerClone);
    }

    // Clone body content
    if (receiptBodyWrapper) {
      const bodyClone = receiptBodyWrapper.cloneNode(true);
      container.appendChild(bodyClone);
    }

    // Clone footer
    if (receiptFooter) {
      container.appendChild(receiptFooter.cloneNode(true));
    }

    document.body.appendChild(container);

    const canvas = await html2canvas(container, {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      logging: false
    });

    container.remove();
    return canvas;
  }

  // Save Image
  $('#saveImgBtn')?.addEventListener('click', async () => {
    const btn = $('#saveImgBtn');
    const originalHTML = btn?.innerHTML;

    try {
      if (btn) btn.innerHTML = '<i class="bi bi-hourglass-split"></i><span>Saving...</span>';

      const canvas = await captureReceiptCanvas();

      if (canvas.toBlob) {
        canvas.toBlob((blob) => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `IA_Cafe_Receipt_${selectedTx?.id || 'tx'}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          Common.toast('Image saved successfully!');
        }, 'image/png', 1);
      } else {
        const url = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = url;
        a.download = `IA_Cafe_Receipt_${selectedTx?.id || 'tx'}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        Common.toast('Image saved successfully!');
      }
    } catch (e) {
      console.error(e);
      Common.toast('Could not save image');
    } finally {
      if (btn) btn.innerHTML = originalHTML;
    }
  });

  // Save PDF
  $('#savePdfBtn')?.addEventListener('click', async () => {
    const btn = $('#savePdfBtn');
    const originalHTML = btn?.innerHTML;

    try {
      if (btn) btn.innerHTML = '<i class="bi bi-hourglass-split"></i><span>Saving...</span>';

      const canvas = await captureReceiptCanvas();
      const imgData = canvas.toDataURL('image/png');
      const { jsPDF } = window.jspdf;

      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'pt',
        format: 'a4'
      });

      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const ratio = Math.min((pageWidth - 80) / canvas.width, (pageHeight - 80) / canvas.height);
      const w = canvas.width * ratio;
      const h = canvas.height * ratio;
      const x = (pageWidth - w) / 2;
      const y = 40;

      pdf.addImage(imgData, 'PNG', x, y, w, h);
      pdf.save(`IA_Cafe_Receipt_${selectedTx?.id || 'tx'}.pdf`);
      Common.toast('PDF saved successfully!');
    } catch (e) {
      console.error(e);
      Common.toast('Could not save PDF');
    } finally {
      if (btn) btn.innerHTML = originalHTML;
    }
  });

  // Share
  $('#shareBtn')?.addEventListener('click', async () => {
    const btn = $('#shareBtn');
    const originalHTML = btn?.innerHTML;

    try {
      if (btn) btn.innerHTML = '<i class="bi bi-hourglass-split"></i><span>...</span>';

      const canvas = await captureReceiptCanvas();
      const blob = await new Promise((res) => canvas.toBlob(b => res(b), 'image/png', 0.95));

      if (!blob) throw new Error('blob failed');

      const file = new File([blob], `IA_Cafe_Receipt_${selectedTx?.id || 'tx'}.png`, { type: 'image/png' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'IA Café VTU Receipt',
          text: `Transaction Receipt - ${money(selectedTx?.amount_charged || selectedTx?.amount || 0)}`
        });
        Common.toast('Shared successfully!');
      } else {
        // Fallback: download
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        Common.toast('Downloaded (share not available)');
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error(e);
        Common.toast('Share not supported on this device');
      }
    } finally {
      if (btn) btn.innerHTML = originalHTML;
    }
  });

  // Greeting
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const greetingEl = $('#greetingText');
  if (greetingEl) greetingEl.textContent = greeting + '!';

  const preset = new URLSearchParams(location.search).get('type');
  const chip=[...$$('.filter-chip')].find(el=>el.dataset.filter===preset);
  if(chip)chip.click();else await loadList();
 const receipt=new URLSearchParams(location.search).get('id');if(/^\d+$/.test(receipt))await openDetails(receipt);
});
