
/**
 * Pricing Page - Dynamic Data Loading
 * Connects to /api/pricing/* endpoints
 */

(async () => {
  // ─────────────────────────────────────────────────────────────────────────
  // State
  // ─────────────────────────────────────────────────────────────────────────
  let meta = null;
  let budgetPlans = [];
  let vtuPlans = [];

  // ─────────────────────────────────────────────────────────────────────────
  // Helpers
  // ─────────────────────────────────────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);
  const fmt = (n) => `₦${Number(n).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtInt = (n) => `₦${Math.round(Number(n)).toLocaleString('en-NG')}`;

  // ─────────────────────────────────────────────────────────────────────────
  // Toast Notification
  // ─────────────────────────────────────────────────────────────────────────
  function showToast(msg, type = 'success') {
    CafeUI.notify(msg ?? '', type);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // API Fetch Wrapper
  // ─────────────────────────────────────────────────────────────────────────
  async function apiFetch(url) {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ msg: 'Request failed' }));
      throw new Error(err.msg || `HTTP ${res.status}`);
    }
    return res.json();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Loading Spinner
  // ─────────────────────────────────────────────────────────────────────────
  function showLoading(container) {
    container.innerHTML = `
      <div class="loading-state">
        <div class="spinner-border text-info" role="status">
          <span class="visually-hidden">Loading...</span>
        </div>
        <p>Loading pricing data...</p>
      </div>
    `;
  }

  function showEmpty(container, icon = 'bi-cloud-download', title = 'No Data', sub = 'No pricing data available') {
    container.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <div class="empty-state-icon"><i class="bi ${icon}"></i></div>
        <h4>${title}</h4>
        <p>${sub}</p>
      </div>
    `;
  }

  function showError(container, msg = 'Failed to load data') {
    container.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <div class="empty-state-icon" style="color:#ef4444;"><i class="bi bi-exclamation-triangle"></i></div>
        <h4>Error Loading Data</h4>
        <p>${msg}</p>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Render: Airtime Cards (Dynamic)
  // ─────────────────────────────────────────────────────────────────────────
  function renderAirtimeCards() {
    const grid = $('#airtimeGrid');
    if (!meta) return;

    const networks = [
      { id: 'mtn', name: 'MTN Nigeria', abbr: 'MTN' },
      { id: 'airtel', name: 'Airtel Nigeria', abbr: 'AIR' },
      { id: 'glo', name: 'Glo Nigeria', abbr: 'GLO' },
      { id: '9mobile', name: '9mobile', abbr: '9M' }
    ];

    grid.innerHTML = networks.map(n => {
      const userDisc = meta.airtime_discount_user;
      const apiDisc = meta.airtime_api_discounts_by_network?.[n.id] || meta.airtime_discount_api;
      return `
        <div class="airtime-card ${n.id}">
          <div class="network-logo">${n.abbr}</div>
          <div class="network-name">${n.name}</div>
          <div class="discount-row">
            <span class="discount-type">Retail (User)</span>
            <span class="discount-value">${userDisc}% off</span>
          </div>
          <div class="discount-row">
            <span class="discount-type">Developer (API)</span>
            <span class="discount-value">${apiDisc}% off</span>
          </div>
        </div>
      `;
    }).join('');

    // Update discount badge
    const maxDisc = Math.max(meta.airtime_discount_user, ...Object.values(meta.airtime_api_discounts_by_network || {}));
    const badge = document.querySelector('#panel-airtime .discount-badge');
    if (badge) badge.innerHTML = `<i class="bi bi-percent"></i> Up to ${maxDisc}% Discount`;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Render: Budget Data Plans
  // ─────────────────────────────────────────────────────────────────────────
  function renderBudgetPlans(plans, search = '') {
    const grid = $('#bdGrid');
    if (!plans.length) {
      showEmpty(grid);
      return;
    }

    const filtered = search
      ? plans.filter(p => p.name?.toLowerCase().includes(search.toLowerCase()) ||
                         p.network_name?.toLowerCase().includes(search.toLowerCase()))
      : plans;

    if (!filtered.length) {
      showEmpty(grid, 'bi-search', 'No Results', 'No plans match your search');
      return;
    }

    grid.innerHTML = filtered.map(p => {
      const netClass = { 1: 'mtn', 2: 'glo', 3: 'nmobile', 4: 'airtel' }[p.network_id] || '';
      const netAbbr = { 1: 'MTN', 2: 'GLO', 3: '9M', 4: 'AIR' }[p.network_id] || '';
      return `
        <div class="pricing-card">
          <div class="pricing-card-header">
            <div class="pricing-card-network">
              <span class="network-badge ${netClass}">${netAbbr}</span>
              <span class="pricing-card-name">${p.network_name || 'Unknown'}</span>
            </div>
            <span class="pricing-card-id">${p.data_plan || p.id}</span>
          </div>
          <div class="pricing-card-body">
            <div class="pricing-plan-name">${p.name || 'Unknown Plan'}</div>
            <div class="pricing-validity">
              <i class="bi bi-clock"></i>
              ${p.validity || p.data_type || 'N/A'}
            </div>
          </div>
          <div class="pricing-card-footer">
            <div class="price-column">
              <div class="price-label">Retail</div>
              <div class="price-value retail">${fmt(p.user_price)}</div>
            </div>
            <div class="price-column">
              <div class="price-label">API</div>
              <div class="price-value api">${fmt(p.api_price)}</div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Render: VTU Data Plans
  // ─────────────────────────────────────────────────────────────────────────
  function renderVtuPlans(plans, search = '') {
    const grid = $('#vtuDataGrid');
    if (!plans.length) {
      showEmpty(grid);
      return;
    }

    const filtered = search
      ? plans.filter(p => p.name?.toLowerCase().includes(search.toLowerCase()))
      : plans;

    if (!filtered.length) {
      showEmpty(grid, 'bi-search', 'No Results', 'No plans match your search');
      return;
    }

    const serviceColors = {
      'Mtn': 'mtn', 'Airtel': 'airtel', 'Glo': 'glo',
      '9mobile': 'nmobile', 'Smile': 'smile'
    };
    const serviceAbbr = {
      'Mtn': 'MTN', 'Airtel': 'AIR', 'Glo': 'GLO',
      '9mobile': '9M', 'Smile': 'SMI'
    };

    grid.innerHTML = filtered.map(p => {
      const sc = serviceColors[p.service_id] || '';
      const sa = serviceAbbr[p.service_id] || p.service_id?.substring(0, 3).toUpperCase() || '???';
      const available = p.availability === 'yes' || p.availability === true;
      return `
        <div class="pricing-card" style="${!available ? 'opacity:0.6;' : ''}">
          <div class="pricing-card-header">
            <div class="pricing-card-network">
              <span class="network-badge ${sc}">${sa}</span>
              <span class="pricing-card-name">${p.service_id}</span>
            </div>
            <span class="pricing-card-id">${p.variation_id}</span>
          </div>
          <div class="pricing-card-body">
            <div class="pricing-plan-name">${p.name || 'Unknown Plan'}</div>
            <div class="pricing-validity">
              <i class="bi bi-check-circle" style="${available ? 'color:#22c55e;' : 'color:#ef4444;'}"></i>
              ${available ? 'Active' : 'Unavailable'}
            </div>
          </div>
          <div class="pricing-card-footer">
            <div class="price-column">
              <div class="price-label">Retail</div>
              <div class="price-value retail">${fmt(p.retail_price)}</div>
            </div>
            <div class="price-column">
              <div class="price-label">API</div>
              <div class="price-value api">${fmt(p.api_price)}</div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Update: Electricity & Betting Fees (Dynamic)
  // ─────────────────────────────────────────────────────────────────────────
  function updateFees() {
    if (!meta) return;

    // Electricity fees
    const elecUser = $('#elecFeeUser');
    const elecApi = $('#elecFeeApi');
    if (elecUser) elecUser.textContent = meta.electricity_fee_user > 0 ? fmtInt(meta.electricity_fee_user) : 'Free';
    if (elecApi) elecApi.textContent = meta.electricity_fee_api > 0 ? fmtInt(meta.electricity_fee_api) : '₦0 (Free)';

    // Betting fees
    const betUser = $('#betFeeUser');
    const betApi = $('#betFeeApi');
    if (betUser) betUser.textContent = meta.betting_fee_user > 0 ? fmtInt(meta.betting_fee_user) : 'Free';
    if (betApi) betApi.textContent = meta.betting_fee_api > 0 ? fmtInt(meta.betting_fee_api) : '₦0 (Free)';
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Update: ePINs (Dynamic)
  // ─────────────────────────────────────────────────────────────────────────
  function updateEPins() {
    if (!meta) return;

    const epins = meta.epins_retail || {};
    const rows = document.querySelectorAll('#panel-epins .epin-section:first-child .epin-table-row');
    const networks = ['mtn', 'airtel', 'glo', '9mobile'];

    rows.forEach((row, i) => {
      const net = networks[i];
      const prices = row.querySelectorAll('.price');
      if (prices.length >= 4 && epins[100] !== undefined) {
        prices[0].textContent = fmtInt(epins[100]);
        prices[1].textContent = fmtInt(epins[200] || epins[100] * 2);
        prices[2].textContent = fmtInt(epins[500] || epins[100] * 5);
        prices[3].textContent = fmtInt(epins[1000] || epins[100] * 10);
      }
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Init: Tab Switching
  // ─────────────────────────────────────────────────────────────────────────
  function initTabs() {
    $$('.category-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;

        // Update tab active states
        $$('.category-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');

        // Update panel visibility
        $$('.tab-panel').forEach(p => p.classList.remove('active'));
        const panel = $(`#panel-${target}`);
        if (panel) panel.classList.add('active');
      });
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Init: Budget Data Controls
  // ─────────────────────────────────────────────────────────────────────────
  function initBudgetData() {
    const networkSelect = $('#bdNetwork');
    const searchInput = $('#bdSearch');
    const loadBtn = $('#btnBDPlans');
    const updatedSpan = $('#bdUpdated span');
    let lastUpdated = null;

    async function loadPlans() {
      const networkId = networkSelect?.value;
      const search = searchInput?.value || '';
      const grid = $('#bdGrid');

      showLoading(grid);

      try {
        const data = await apiFetch(`/api/pricing/budget-data/plans?network_id=${networkId}`);
        budgetPlans = data.items || [];
        renderBudgetPlans(budgetPlans, search);

        if (data.updatedAt) {
          lastUpdated = new Date(data.updatedAt);
          updatedSpan.textContent = `Updated ${lastUpdated.toLocaleTimeString('en-NG')}`;
        }
      } catch (e) {
        showError(grid, e.message);
        showToast('Failed to load budget data plans', 'info');
      }
    }

    loadBtn?.addEventListener('click', loadPlans);
    searchInput?.addEventListener('input', () => renderBudgetPlans(budgetPlans, searchInput.value));

    // Auto-load first network on page open
    loadPlans();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Init: VTU Data Controls
  // ─────────────────────────────────────────────────────────────────────────
  function initVtuData() {
    const serviceSelect = $('#vtuDataService');
    const searchInput = $('#vtuDataSearch');
    const loadBtn = $('#btnVtuData');
    const updatedSpan = $('#vtuDataUpdated span');
    let lastUpdated = null;

    async function loadPlans() {
      const serviceId = serviceSelect?.value;
      const search = searchInput?.value || '';
      const grid = $('#vtuDataGrid');

      showLoading(grid);

      try {
        const data = await apiFetch(`/api/pricing/vtu-data/plans?service_id=${serviceId}`);
        vtuPlans = data.items || [];
        renderVtuPlans(vtuPlans, search);

        if (data.updatedAt) {
          lastUpdated = new Date(data.updatedAt);
          updatedSpan.textContent = `Updated ${lastUpdated.toLocaleTimeString('en-NG')}`;
        }
      } catch (e) {
        showError(grid, e.message);
        showToast('Failed to load VTU data plans', 'info');
      }
    }

    loadBtn?.addEventListener('click', loadPlans);
    searchInput?.addEventListener('input', () => renderVtuPlans(vtuPlans, searchInput.value));

    // Pre-select MTN and auto-load
    loadPlans();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Init: SMM Panel (Placeholder - add endpoint when available)
  // ─────────────────────────────────────────────────────────────────────────
  function initSMM() {
    const loadBtn = $('#btnSmm');
    const searchInput = $('#smmSearch');
    const grid = $('#smmGrid');
    const updatedSpan = $('#smmUpdated span');

    // Check if backend has SMM endpoint
    async function loadServices() {
      showLoading(grid);
      try {
        const data = await apiFetch('/api/pricing/smm/services');
        // Render when endpoint is available
        showEmpty(grid, 'bi-tools', 'Coming Soon', 'SMM pricing endpoint not yet configured');
      } catch (e) {
        // Endpoint not available - show placeholder
        showEmpty(grid, 'bi-tools', 'Coming Soon', 'SMM pricing endpoint not yet configured');
      }
    }

    loadBtn?.addEventListener('click', loadServices);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Init: Header User Info
  // ─────────────────────────────────────────────────────────────────────────
  function initHeader() {
    // Wait for common.js to populate header
    setTimeout(() => {
      const userName = $('#userNameHeader');
      const greeting = $('#greetingText');
      const wallet = $('#walletHeader');

      // These are handled by common.js but we can enhance
      if (userName && !userName.textContent?.includes('Loading')) {
        console.log('User header ready');
      }
    }, 500);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Main Init
  // ─────────────────────────────────────────────────────────────────────────
  async function init() {
    try {
      // 1. Load metadata first
      const data = await apiFetch('/api/pricing/meta');
      meta = data.meta;

      // 2. Render dynamic sections
      renderAirtimeCards();
      updateFees();
      updateEPins();

      // 3. Init controls
      initTabs();
      initBudgetData();
      initVtuData();
      initSMM();
      initHeader();

      // 4. Show success toast
      showToast('Pricing data loaded successfully');

    } catch (e) {
      console.error('Pricing init error:', e);
      showToast('Failed to load pricing metadata', 'info');

      // Still initialize tabs so page is navigable
      initTabs();
    }
  }

  // Start
  init();

})();
