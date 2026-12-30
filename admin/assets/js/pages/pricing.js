// 
// ═══════════════════════════════════════════════════════════════════
//  Pricing Manager Page — Full JavaScript
//
//  Features:
//  • Inline click-to-edit prices (click any price → type → Enter)
//  • Auto-calculates VTU owner price when API price changes
//  • Warning banner with pricing problem counts
//  • Bulk margin/markup setting
//  • Auto-calculate VTU owner prices
//  • Copy prices between providers
//  • Export CSV
//  • Full filter + sort + pagination
// ═══════════════════════════════════════════════════════════════════
(() => {
  'use strict';

  // ─── Helpers ──────────────────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const API = '/api/admin/pricing';

  // ─── State ────────────────────────────────────────────
  const state = {
    data:        [],
    total:       0,
    page:        1,
    pageSize:    50,
    sort:        'network_id:asc',
    q:           '',
    network_id:  '',
    provider:    '',
    data_type:   '',
    active:      '',
    warningsOnly: false,
    loading:     false,
    summary:     null,
    warnings:    null,
    savingIds:   new Set()  // track which rows are currently saving
  };

  // ─── DOM refs ─────────────────────────────────────────
  const qEl              = $('#q');
  const networkFilter    = $('#networkFilter');
  const providerFilter   = $('#providerFilter');
  const typeFilter       = $('#typeFilter');
  const activeFilter     = $('#activeFilter');
  const warningsOnly     = $('#warningsOnly');
  const pageSize         = $('#pageSize');
  const sortSelect       = $('#sortSelect');
  const refreshBtn       = $('#refreshBtn');
  const exportBtn        = $('#exportBtn');
  const tableLoading     = $('#tableLoading');
  const tableWrap        = $('#tableWrap');
  const priceTable       = $('#priceTable');
  const tableStats       = $('#tableStats');
  const pagerStats       = $('#pagerStats');
  const prevPage         = $('#prevPage');
  const nextPage         = $('#nextPage');
  const pageInput        = $('#pageInput');
  const warningBanner    = $('#warningBanner');
  const warnCount        = $('#warnCount');
  const warnPills        = $('#warnPills');
  const showWarningsBtn  = $('#showWarningsBtn');
  const autoCalcVtuBtn   = $('#autoCalcVtuBtn');
  const statsRow         = $('#statsRow');
  const warningsLoading  = $('#warningsLoading');
  const warningsList     = $('#warningsList');
  const refreshWarningsBtn = $('#refreshWarningsBtn');
  const warnNetworkFilter= $('#warnNetworkFilter');
  const warnProviderFilter = $('#warnProviderFilter');
  const toastEl          = $('#toast');
  const confirmModal     = $('#confirmModal');
  const confirmTitle     = $('#confirmTitle');
  const confirmMsg       = $('#confirmMsg');
  let   confirmYesBtn    = $('#confirmYesBtn');
  const warningModal     = $('#warningModal');
  const warningModalTitle = $('#warningModalTitle');
  const warningModalContent = $('#warningModalContent');
  const themeBtn         = $('#themeBtn');

  // Bulk tools
  const bm_network       = $('#bm_network');
  const bm_provider      = $('#bm_provider');
  const bm_type          = $('#bm_type');
  const bm_method        = $('#bm_method');
  const bm_amount        = $('#bm_amount');
  const bm_amount_label  = $('#bm_amount_label');
  const bm_amount_hint   = $('#bm_amount_hint');
  const bm_field         = $('#bm_field');
  const bm_auto_vtu      = $('#bm_auto_vtu');
  const applyMarginBtn   = $('#applyMarginBtn');
  const bulkMarginResult = $('#bulkMarginResult');
  const vtu_network      = $('#vtu_network');
  const vtu_provider     = $('#vtu_provider');
  const autoCalcBtn      = $('#autoCalcBtn');
  const vtuCalcResult    = $('#vtuCalcResult');
  const cp_from          = $('#cp_from');
  const cp_to            = $('#cp_to');
  const cp_network       = $('#cp_network');
  const cp_fields        = $('#cp_fields');
  const copyPricesBtn    = $('#copyPricesBtn');
  const copyResult       = $('#copyResult');


  // ═══════════════════════════════════════════════════════
  //  UTILITIES
  // ═══════════════════════════════════════════════════════
  function show(el)      { el?.classList.remove('hidden'); }
  function hide(el)      { el?.classList.add('hidden'); }
  function modalShow(el) { el?.classList.add('show'); }
  function modalHide(el) { el?.classList.remove('show'); }

  function fmtMoney(v) {
    if (v === null || v === undefined || v === '' || isNaN(Number(v))) return '—';
    return new Intl.NumberFormat('en-NG', {
      style: 'currency', currency: 'NGN', maximumFractionDigits: 2
    }).format(Number(v));
  }

  function fmtMargin(v) {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    if (isNaN(n)) return '—';
    const cls = n < 0 ? 'margin-negative' : n < 10 ? 'margin-low' : 'margin-good';
    return `<span class="${cls}">${fmtMoney(n)}</span>`;
  }

  function escapeHTML(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'
    }[c]));
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  function showToast(msg, type = 'ok') {
    CafeUI.notify(msg ?? '', type);
  }

  async function fetchJSON(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    if (res.status === 401) {
      showToast('Session expired', 'danger');
      setTimeout(() => { window.location.href = '/admin/login'; }, 1500);
      throw new Error('Unauthorized');
    }
    let data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok || data.success === false) {
      throw new Error(data.msg || data.message || `Request failed (${res.status})`);
    }
    return data;
  }

  function confirmAction(title, msg) {
    return new Promise(resolve => {
      if (!confirmModal) { resolve(CafeUI.confirm(`${title}\n\n${msg}`)); return; }
      if (confirmTitle) confirmTitle.textContent = title;
      if (confirmMsg)   confirmMsg.textContent   = msg;
      modalShow(confirmModal);

      let resolved = false;
      const done = val => {
        if (resolved) return;
        resolved = true;
        modalHide(confirmModal);
        resolve(val);
      };

      const newBtn = confirmYesBtn.cloneNode(true);
      confirmYesBtn.replaceWith(newBtn);
      confirmYesBtn = newBtn;

      newBtn.addEventListener('click', () => done(true), { once: true });
      $$('[data-close="#confirmModal"]').forEach(b =>
        b.addEventListener('click', () => done(false), { once: true }));
      confirmModal.addEventListener('click', e => {
        if (e.target === confirmModal) done(false);
      }, { once: true });
    });
  }

  function providerBadgeStyle(name) {
    const map = {
      'VTU 2': { bg:'rgba(59,130,246,.15)',  border:'rgba(59,130,246,.5)',  color:'#3b82f6' },
      'VTU 3': { bg:'rgba(245,158,11,.15)',  border:'rgba(245,158,11,.5)', color:'#f59e0b' },
      'VTU 4': { bg:'rgba(168,85,247,.15)',  border:'rgba(168,85,247,.5)', color:'#a855f7' }
    };
    return map[name] || { bg:'rgba(100,100,100,.15)', border:'rgba(100,100,100,.4)', color:'#6b7280' };
  }

  // Calculate VTU owner price client-side for preview
  function calcVtu(providerPrice, apiPrice) {
    const pp  = Number(providerPrice);
    const api = Number(apiPrice);
    if (!Number.isFinite(pp) || !Number.isFinite(api) || pp <= 0 || api <= 0) return null;
    return Math.round((pp + (api - pp) / 2) * 100) / 100;
  }


  // ═══════════════════════════════════════════════════════
  //  TABS
  // ═══════════════════════════════════════════════════════
  function initTabs() {
    $$('.tab-bar .tab').forEach(tab => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });
  }

  function switchTab(name) {
    $$('.tab-bar .tab').forEach(t =>
      t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-content').forEach(c =>
      c.classList.toggle('hidden', c.id !== `tab-${name}`));
    if (name === 'warnings') loadWarnings();
  }


  // ═══════════════════════════════════════════════════════
  //  LOAD SUMMARY + WARNINGS BANNER
  // ═══════════════════════════════════════════════════════
  async function loadSummary() {
    try {
      const data = await fetchJSON(`${API}/summary`);
      state.summary = data;
      renderStatsRow(data.overview);
      renderWarningBanner(data.overview);
    } catch (e) {
      console.warn('Summary load failed:', e.message);
    }
  }

  function renderStatsRow(overview) {
    if (!statsRow || !overview) return;

    const items = [
      { val: overview.total_plans,     lbl: 'Total Plans',        color: '' },
      { val: overview.active_plans,    lbl: 'Active',             color: '#10b981' },
      { val: overview.missing_user_price, lbl: 'No User Price',   color: '#f97316' },
      { val: overview.missing_api_price,  lbl: 'No API Price',    color: '#f97316' },
      { val: overview.selling_at_loss, lbl: 'Selling at Loss',    color: '#ef4444' },
      { val: overview.low_margin,      lbl: 'Low Margin (<₦10)',  color: '#f97316' },
      {
        val: fmtMoney(overview.avg_user_margin),
        lbl: 'Avg User Margin',
        color: ''
      }
    ];

    statsRow.innerHTML = items.map(item => `
      <div class="stat-box">
        <div class="sv" ${item.color ? `style="color:${item.color};"` : ''}>
          ${escapeHTML(String(item.val ?? '—'))}
        </div>
        <div class="sl">${item.lbl}</div>
      </div>
    `).join('');
  }

  function renderWarningBanner(overview) {
    if (!warningBanner || !overview) return;

    const totalWarnings =
      (overview.selling_at_loss || 0) +
      (overview.missing_user_price || 0) +
      (overview.missing_api_price || 0) +
      (overview.api_higher_than_user || 0) +
      (overview.provider_disabled_but_active || 0) +
      (overview.low_margin || 0);

    if (totalWarnings === 0) {
      warningBanner.classList.add('hidden');
      return;
    }

    warningBanner.classList.remove('hidden');
    if (warnCount) warnCount.textContent = totalWarnings;

    const pills = [];
    if (overview.selling_at_loss > 0) {
      pills.push({ label: `${overview.selling_at_loss} Selling at Loss`, cls: 'critical' });
    }
    if (overview.missing_user_price > 0) {
      pills.push({ label: `${overview.missing_user_price} No User Price`, cls: 'warning' });
    }
    if (overview.missing_api_price > 0) {
      pills.push({ label: `${overview.missing_api_price} No API Price`, cls: 'warning' });
    }
    if (overview.api_higher_than_user > 0) {
      pills.push({ label: `${overview.api_higher_than_user} API > User`, cls: 'warning' });
    }
    if (overview.provider_disabled_but_active > 0) {
      pills.push({ label: `${overview.provider_disabled_but_active} Provider Disabled`, cls: 'critical' });
    }
    if (overview.low_margin > 0) {
      pills.push({ label: `${overview.low_margin} Low Margin`, cls: 'info' });
    }

    if (warnPills) {
      warnPills.innerHTML = pills.map(p =>
        `<span class="warn-pill ${p.cls}" onclick="document.getElementById('showWarningsBtn').click()">
          ${escapeHTML(p.label)}
        </span>`
      ).join('');
    }
  }


  // ═══════════════════════════════════════════════════════
  //  LOAD PLANS
  // ═══════════════════════════════════════════════════════
  async function load() {
    if (state.loading) return;
    state.loading = true;

    hide(tableWrap);
    show(tableLoading);

    try {
      const params = new URLSearchParams({
        page:     state.page,
        pageSize: state.pageSize,
        sort:     state.sort
      });

      if (state.q)           params.append('q',             state.q);
      if (state.network_id)  params.append('network_id',    state.network_id);
      if (state.provider)    params.append('provider',      state.provider);
      if (state.data_type)   params.append('data_type',     state.data_type);
      if (state.active !== '') params.append('active',      state.active);
      if (state.warningsOnly) params.append('warnings_only','true');

      const data   = await fetchJSON(`${API}?${params}`);
      state.data   = data.data  || [];
      state.total  = data.total || 0;
      state.page   = data.page  || state.page;

      renderTable();
    } catch (e) {
      showToast('Load failed: ' + e.message, 'danger');
    } finally {
      state.loading = false;
      hide(tableLoading);
      show(tableWrap);
    }
  }


  // ═══════════════════════════════════════════════════════
  //  RENDER TABLE
  // ═══════════════════════════════════════════════════════
  function renderTable() {
    if (!priceTable) return;

    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));

    if (tableStats) {
      tableStats.textContent =
        `${state.total.toLocaleString()} plans — Page ${state.page}/${totalPages}`;
    }
    if (pagerStats) {
      pagerStats.textContent =
        `Showing ${state.data.length} of ${state.total.toLocaleString()}`;
    }
    if (pageInput) pageInput.value = state.page;
    if (prevPage)  prevPage.disabled  = state.page <= 1;
    if (nextPage)  nextPage.disabled  = state.page >= totalPages;

    if (!state.data.length) {
      priceTable.innerHTML = `
        <tbody><tr><td colspan="10"
          style="text-align:center;padding:3rem;opacity:.5;">
          No plans found — try adjusting filters
        </td></tr></tbody>`;
      return;
    }

    priceTable.innerHTML = `
      <thead>
        <tr>
          <th style="min-width:120px;">Network</th>
          <th style="min-width:180px;">Plan Name</th>
          <th>Provider</th>
          <th>Type</th>
          <th style="min-width:110px;">Cost ₦</th>
          <th style="min-width:110px;">User ₦</th>
          <th style="min-width:110px;">API ₦</th>
          <th style="min-width:110px;">VTU ₦</th>
          <th style="min-width:80px;">Margin</th>
          <th>⚠️</th>
        </tr>
      </thead>
      <tbody>
        ${state.data.map(plan => rowHTML(plan)).join('')}
      </tbody>`;

    // Bind inline edit events
    $$('.price-display', priceTable).forEach(el => {
      el.addEventListener('click', () => activateInlineEdit(el));
    });

    $$('.price-input', priceTable).forEach(el => {
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveInlinePrice(el);
        }
        if (e.key === 'Escape') {
          cancelInlineEdit(el);
        }
      });
      el.addEventListener('blur', () => {
        // Small delay to allow Enter to fire first
        setTimeout(() => {
          if (el.classList.contains('editing')) cancelInlineEdit(el);
        }, 150);
      });

      // Auto-calc VTU when API price changes
      if (el.dataset.field === 'api_user_price') {
        el.addEventListener('input', () => {
          const planId = el.dataset.id;
          const plan   = state.data.find(p => String(p.id) === String(planId));
          if (!plan) return;

          const newApi = Number(el.value);
          const pp     = Number(plan.provider_price);
          const vtu    = calcVtu(pp, newApi);

          if (vtu !== null) {
            const vtuEl = $(`.price-input[data-id="${planId}"][data-field="vtu_owner_price"]`);
            if (vtuEl) {
              vtuEl.dataset.preview = vtu;
              // Show preview in VTU display
              const vtuDisplay = $(`.price-display[data-id="${planId}"][data-field="vtu_owner_price"]`);
              if (vtuDisplay && !vtuDisplay.classList.contains('editing')) {
                vtuDisplay.title = `Preview: ${fmtMoney(vtu)} (save API price to apply)`;
              }
            }
          }
        });
      }
    });

    // Warning icon clicks
    $$('.has-warning-icon', priceTable).forEach(el => {
      el.addEventListener('click', () => showPlanWarnings(el.dataset.id));
    });
  }

  function rowHTML(plan) {
    const bc = providerBadgeStyle(plan.provider);

    const provBadge = `
      <span class="prov-badge"
            style="background:${bc.bg};border:1px solid ${bc.border};color:${bc.color};">
        ${escapeHTML(plan.provider)}
      </span>`;

    const warnIcon = plan.has_warning
      ? `<span class="has-warning-icon" data-id="${plan.id}"
               title="Click to see warnings">⚠️</span>`
      : `<span style="color:#10b981;font-size:.8rem;">✅</span>`;

    return `
      <tr data-id="${plan.id}" ${plan.has_warning ? 'style="background:rgba(239,68,68,.03);"' : ''}>
        <td>
          <div><b>${escapeHTML(plan.network_name || '')}</b></div>
          <div class="small muted">#${plan.network_id}</div>
        </td>
        <td>
          <div style="max-width:200px;">
            <b>${escapeHTML(plan.name || '')}</b>
          </div>
          <div class="small muted">
            ${escapeHTML(plan.volume || '')}
            ${plan.validity ? `• ${escapeHTML(plan.validity)}` : ''}
          </div>
          ${plan.is_fallback
            ? '<div class="small" style="color:#8b5cf6;">🔗 Fallback</div>'
            : ''}
        </td>
        <td>${provBadge}</td>
        <td class="small">${escapeHTML(plan.data_type || '—')}</td>

        <!-- Provider Price (locked — needs double confirm) -->
        <td class="price-cell">
          <div class="price-display" data-id="${plan.id}" data-field="provider_price"
               title="Click to update provider cost (requires double confirmation)">
            ${fmtMoney(plan.provider_price)}
          </div>
          <input class="price-input" type="number" step="0.01"
                 data-id="${plan.id}" data-field="provider_price"
                 data-requires-confirm="true"
                 value="${plan.provider_price ?? ''}"/>
        </td>

        <!-- User Price -->
        <td class="price-cell">
          <div class="price-display" data-id="${plan.id}" data-field="user_price"
               title="Click to edit user price"
               ${!plan.user_price ? 'style="color:#ef4444;"' : ''}>
            ${plan.user_price ? fmtMoney(plan.user_price) : '+ Set price'}
          </div>
          <input class="price-input" type="number" step="0.01"
                 data-id="${plan.id}" data-field="user_price"
                 value="${plan.user_price ?? ''}"/>
        </td>

        <!-- API Price -->
        <td class="price-cell">
          <div class="price-display" data-id="${plan.id}" data-field="api_user_price"
               title="Click to edit API price"
               ${!plan.api_user_price ? 'style="color:#f97316;"' : ''}>
            ${plan.api_user_price ? fmtMoney(plan.api_user_price) : '+ Set price'}
          </div>
          <input class="price-input" type="number" step="0.01"
                 data-id="${plan.id}" data-field="api_user_price"
                 value="${plan.api_user_price ?? ''}"/>
        </td>

        <!-- VTU Owner Price -->
        <td class="price-cell">
          <div class="price-display" data-id="${plan.id}" data-field="vtu_owner_price"
               title="Click to edit VTU owner price (or auto-calculated from API price)"
               ${!plan.vtu_owner_price ? 'style="color:#6b7280;"' : ''}>
            ${plan.vtu_owner_price ? fmtMoney(plan.vtu_owner_price) : '—'}
          </div>
          <input class="price-input" type="number" step="0.01"
                 data-id="${plan.id}" data-field="vtu_owner_price"
                 value="${plan.vtu_owner_price ?? ''}"/>
        </td>

        <!-- Margin -->
        <td class="small">${fmtMargin(plan.user_margin)}</td>

        <!-- Warning -->
        <td>${warnIcon}</td>
      </tr>`;
  }


  // ═══════════════════════════════════════════════════════
  //  INLINE PRICE EDITING
  // ═══════════════════════════════════════════════════════
  function activateInlineEdit(displayEl) {
    const id    = displayEl.dataset.id;
    const field = displayEl.dataset.field;

    // Deactivate any other active edits first
    $$('.price-display.editing', priceTable).forEach(el => cancelInlineEdit(
      $(`.price-input[data-id="${el.dataset.id}"][data-field="${el.dataset.field}"]`)
    ));

    displayEl.classList.add('editing');

    const inputEl = $(`.price-input[data-id="${id}"][data-field="${field}"]`);
    if (inputEl) {
      inputEl.classList.add('editing');
      inputEl.focus();
      inputEl.select();
    }
  }

  function cancelInlineEdit(inputEl) {
    if (!inputEl) return;
    const id    = inputEl.dataset.id;
    const field = inputEl.dataset.field;
    const plan  = state.data.find(p => String(p.id) === String(id));

    inputEl.classList.remove('editing');
    if (plan) inputEl.value = plan[field] ?? '';

    const displayEl = $(`.price-display[data-id="${id}"][data-field="${field}"]`);
    if (displayEl) displayEl.classList.remove('editing');
  }

  async function saveInlinePrice(inputEl) {
    const id    = inputEl.dataset.id;
    const field = inputEl.dataset.field;
    const val   = inputEl.value.trim();

    if (val === '') {
      cancelInlineEdit(inputEl);
      return;
    }

    const newVal = Number(val);
    if (!Number.isFinite(newVal) || newVal < 0) {
      showToast('Enter a valid price', 'warn');
      inputEl.focus();
      return;
    }

    // Prevent double-save
    if (state.savingIds.has(`${id}_${field}`)) return;
    state.savingIds.add(`${id}_${field}`);

    // Provider price needs double confirmation
    if (inputEl.dataset.requiresConfirm === 'true') {
      const ok = await confirmAction(
        'Update Provider Cost',
        `Set provider cost to ${fmtMoney(newVal)}?\n\nThis is what YOU pay the provider. Make sure this is correct.`
      );
      if (!ok) {
        cancelInlineEdit(inputEl);
        state.savingIds.delete(`${id}_${field}`);
        return;
      }
    }

    // Show saving indicator
    const displayEl = $(`.price-display[data-id="${id}"][data-field="${field}"]`);
    if (displayEl) displayEl.textContent = '⏳';

    try {
      const body = { [field]: newVal };

      // For provider price, add confirm
      if (field === 'provider_price') {
        body.confirm_provider_price = newVal;
      }

      // Auto-calculate VTU if saving API price
      if (field === 'api_user_price') {
        body.auto_vtu = true;
      }

      const data = await fetchJSON(`${API}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });

      // Update state
      const planIdx = state.data.findIndex(p => String(p.id) === String(id));
      if (planIdx !== -1) {
        state.data[planIdx] = { ...state.data[planIdx], ...data.plan };
      }

      // Update all cells for this plan
      updatePlanRow(id, data.plan);

      showToast(`${field.replace(/_/g, ' ')} updated ✅`);

    } catch (e) {
      showToast('Save failed: ' + e.message, 'danger');
      cancelInlineEdit(inputEl);
    } finally {
      state.savingIds.delete(`${id}_${field}`);
    }
  }

  // Update a single row after save without full re-render
  function updatePlanRow(id, plan) {
    const fields = ['provider_price', 'user_price', 'api_user_price', 'vtu_owner_price'];

    for (const field of fields) {
      const displayEl = $(`.price-display[data-id="${id}"][data-field="${field}"]`);
      const inputEl   = $(`.price-input[data-id="${id}"][data-field="${field}"]`);

      if (displayEl) {
        displayEl.classList.remove('editing');
        displayEl.textContent = plan[field] ? fmtMoney(plan[field]) : (
          field === 'vtu_owner_price' ? '—' : '+ Set price'
        );
      }
      if (inputEl) {
        inputEl.classList.remove('editing');
        inputEl.value = plan[field] ?? '';
      }
    }

    // Update margin cell
    const row = $(`tr[data-id="${id}"]`);
    if (row) {
      const marginCell = row.querySelectorAll('td');
      // Margin is the 9th td (index 8)
      const marginTd = marginCell[8];
      if (marginTd && plan.user_margin !== undefined) {
        marginTd.innerHTML = fmtMargin(plan.user_margin);
      }

      // Update warning indicator
      const warnTd = marginCell[9];
      if (warnTd && plan.has_warning !== undefined) {
        warnTd.innerHTML = plan.has_warning
          ? `<span class="has-warning-icon" data-id="${id}" title="Click to see warnings">⚠️</span>`
          : `<span style="color:#10b981;font-size:.8rem;">✅</span>`;

        const newWarnIcon = warnTd.querySelector('.has-warning-icon');
        if (newWarnIcon) {
          newWarnIcon.addEventListener('click', () => showPlanWarnings(id));
        }
      }
    }
  }


  // ═══════════════════════════════════════════════════════
  //  SHOW PLAN WARNINGS
  // ═══════════════════════════════════════════════════════
  async function showPlanWarnings(planId) {
    const plan = state.data.find(p => String(p.id) === String(planId));
    if (!plan) return;

    if (warningModalTitle) {
      warningModalTitle.textContent = `Warnings: ${plan.name}`;
    }

    // Fetch detailed warnings for this plan
    try {
      const data = await fetchJSON(`${API}/warnings?network_id=${plan.network_id}&provider=${encodeURIComponent(plan.provider)}`);
      const planWarning = (data.all_plans || []).find(p => String(p.id) === String(planId));

      if (!planWarning || !planWarning.warnings?.length) {
        if (warningModalContent) {
          warningModalContent.innerHTML = `
            <div style="text-align:center;padding:1rem;opacity:.5;">
              No current warnings for this plan ✅
            </div>`;
        }
      } else {
        const WARNING_INFO = {
          LOSS_USER:                      { label: 'Selling at Loss (User)',       sev: 'critical', msg: 'Provider cost is higher than your user price — you lose money on every sale' },
          LOSS_API:                       { label: 'Selling at Loss (API)',        sev: 'critical', msg: 'Provider cost is higher than your API price' },
          LOSS_VTU:                       { label: 'Selling at Loss (VTU)',        sev: 'critical', msg: 'Provider cost is higher than VTU owner price' },
          API_HIGHER_THAN_USER:           { label: 'API Price > User Price',       sev: 'warning',  msg: 'API resellers pay MORE than regular users — this is usually wrong' },
          VTU_HIGHER_THAN_API:            { label: 'VTU Price > API Price',        sev: 'warning',  msg: 'VTU owners pay more than API users — should be less' },
          NO_USER_PRICE:                  { label: 'No User Price Set',            sev: 'warning',  msg: 'Users cannot buy this plan — no price set' },
          NO_API_PRICE:                   { label: 'No API Price Set',             sev: 'info',     msg: 'API resellers cannot buy this plan' },
          LOW_MARGIN:                     { label: 'Low Profit Margin',            sev: 'warning',  msg: 'Margin is less than ₦10 — barely profitable' },
          PROVIDER_DISABLED_BUT_YOURS_ACTIVE: { label: 'Provider Disabled This Plan', sev: 'critical', msg: 'Provider turned this off but yours is still active — purchases may fail' },
          PRICE_CHANGED_SINCE_SYNC:       { label: 'Price Changed Since Sync',     sev: 'info',     msg: 'Provider price changed — check if you need to update your prices' }
        };

        const sevColor = { critical: '#ef4444', warning: '#f97316', info: '#3b82f6' };

        if (warningModalContent) {
          warningModalContent.innerHTML = `
            <div class="small muted" style="margin-bottom:10px;">
              ${plan.name} • ${plan.network_name} • ${plan.provider}
            </div>
            <div style="margin-bottom:12px;">
              <b>Current prices:</b>
              <div class="small" style="margin-top:4px;">
                Cost: ${fmtMoney(plan.provider_price)} →
                VTU: ${fmtMoney(plan.vtu_owner_price)} →
                API: ${fmtMoney(plan.api_user_price)} →
                User: ${fmtMoney(plan.user_price)}
              </div>
            </div>
            ${planWarning.warnings.map(code => {
              const info = WARNING_INFO[code] || { label: code, sev: 'info', msg: '' };
              const color = sevColor[info.sev] || '#6b7280';
              return `
                <div style="padding:8px 12px;border-radius:6px;margin-bottom:6px;
                            background:${color}10;border:1px solid ${color}30;">
                  <div style="color:${color};font-weight:700;font-size:.85rem;">
                    ${escapeHTML(info.label)}
                  </div>
                  <div class="small muted" style="margin-top:2px;">
                    ${escapeHTML(info.msg)}
                  </div>
                </div>`;
            }).join('')}`;
        }
      }
    } catch (e) {
      if (warningModalContent) {
        warningModalContent.innerHTML = `
          <div style="color:#ef4444;padding:1rem;">
            Failed to load warning details: ${escapeHTML(e.message)}
          </div>`;
      }
    }

    modalShow(warningModal);
  }


  // ═══════════════════════════════════════════════════════
  //  LOAD WARNINGS TAB
  // ═══════════════════════════════════════════════════════
  async function loadWarnings() {
    show(warningsLoading);
    try {
      const params = new URLSearchParams();
      if (warnNetworkFilter?.value)  params.append('network_id', warnNetworkFilter.value);
      if (warnProviderFilter?.value) params.append('provider', warnProviderFilter.value);

      const data = await fetchJSON(`${API}/warnings?${params}`);
      state.warnings = data;
      renderWarnings(data);
    } catch (e) {
      showToast('Failed to load warnings', 'danger');
    } finally {
      hide(warningsLoading);
    }
  }

  function renderWarnings(data) {
    if (!warningsList) return;

    if (!data.total_plans_with_warnings) {
      warningsList.innerHTML = `
        <div style="text-align:center;padding:3rem;opacity:.5;">
          🎉 No pricing warnings found! All plans look good.
        </div>`;
      return;
    }

    const sevColor = { critical:'#ef4444', warning:'#f97316', info:'#3b82f6' };
    const types    = data.warning_types || [];

    warningsList.innerHTML = types.map(wt => {
      const color = sevColor[wt.severity] || '#6b7280';
      return `
        <div class="warning-detail">
          <div class="wd-head">
            <div>
              <span class="warn-pill ${wt.severity}">
                ${wt.severity.toUpperCase()}
              </span>
              <b style="margin-left:8px;">${escapeHTML(wt.label)}</b>
              <span class="small muted" style="margin-left:6px;">
                (${wt.count} plan${wt.count !== 1 ? 's' : ''})
              </span>
            </div>
          </div>
          <div class="small muted" style="margin-bottom:8px;">
            ${escapeHTML(wt.message)}
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plan Name</th>
                  <th>Provider</th>
                  <th>Network</th>
                  <th>Cost ₦</th>
                  <th>User ₦</th>
                  <th>API ₦</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${wt.plans.slice(0, 20).map(p => {
                  const bc = providerBadgeStyle(p.provider);
                  return `
                    <tr>
                      <td><b>${escapeHTML(p.name || '')}</b></td>
                      <td>
                        <span class="prov-badge"
                              style="background:${bc.bg};border:1px solid ${bc.border};color:${bc.color};">
                          ${escapeHTML(p.provider)}
                        </span>
                      </td>
                      <td class="small">${escapeHTML(p.network_name || '')}</td>
                      <td class="small">${fmtMoney(p.provider_price)}</td>
                      <td class="small ${!p.user_price ? 'margin-negative' : ''}">
                        ${fmtMoney(p.user_price)}
                      </td>
                      <td class="small">${fmtMoney(p.api_user_price)}</td>
                      <td>
                        <button class="btn ghost js-go-to-plan"
                                data-id="${p.id}"
                                style="font-size:.72rem;">
                          ✏️ Edit Price
                        </button>
                      </td>
                    </tr>`;
                }).join('')}
                ${wt.plans.length > 20
                  ? `<tr><td colspan="7" class="small muted" style="text-align:center;padding:8px;">
                       ...and ${wt.plans.length - 20} more
                     </td></tr>`
                  : ''}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join('');

    // Go to plan in table
    $$('.js-go-to-plan', warningsList).forEach(btn => {
      btn.addEventListener('click', () => {
        switchTab('plans');
        // Find plan in table and highlight
        setTimeout(() => {
          const row = $(`tr[data-id="${btn.dataset.id}"]`);
          if (row) {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            row.style.outline = '2px solid var(--accent)';
            setTimeout(() => { row.style.outline = ''; }, 3000);
          }
        }, 300);
      });
    });
  }


  // ═══════════════════════════════════════════════════════
  //  BULK TOOLS
  // ═══════════════════════════════════════════════════════

  // ── Method hint text ──────────────────────────────────
  bm_method?.addEventListener('change', () => {
    const m = bm_method.value;
    if (bm_amount_label) {
      bm_amount_label.textContent =
        m === 'percent' ? 'Markup %' :
        m === 'flat'    ? 'Flat ₦ Markup' :
                          'Exact Price ₦';
    }
    if (bm_amount_hint) {
      bm_amount_hint.textContent =
        m === 'percent' ? 'e.g. 20 = add 20% to provider cost' :
        m === 'flat'    ? 'e.g. 50 = add ₦50 to provider cost' :
                          'e.g. 700 = set price to exactly ₦700';
    }
  });

  // ── Apply bulk margin ─────────────────────────────────
  applyMarginBtn?.addEventListener('click', async () => {
    const method  = bm_method?.value;
    const amount  = bm_amount?.value?.trim();
    const field   = bm_field?.value;
    const network = bm_network?.value;
    const provider= bm_provider?.value;
    const type    = bm_type?.value?.trim();
    const autoVtu = bm_auto_vtu?.checked;

    if (!amount) { showToast('Enter an amount', 'warn'); return; }

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount)) { showToast('Enter a valid number', 'warn'); return; }

    const desc =
      `${method === 'percent' ? `${numAmount}% markup` : method === 'flat' ? `₦${numAmount} markup` : `Set to ₦${numAmount}`}` +
      ` on ${field.replace(/_/g, ' ')}` +
      (network  ? ` for network ${network}`   : '') +
      (provider ? ` for ${provider}`          : '') +
      (type     ? ` for type ${type}`         : '') +
      (!network && !provider && !type ? ' for ALL plans' : '');

    const ok = await confirmAction('Apply Bulk Markup', `${desc}\n\nAre you sure?`);
    if (!ok) return;

    try {
      if (bulkMarginResult) bulkMarginResult.textContent = '⏳ Applying…';
      applyMarginBtn.disabled = true;

      const body = { method, amount: numAmount, price_field: field, auto_vtu: autoVtu };
      if (network)  body.network_id = Number(network);
      if (provider) body.provider   = provider;
      if (type)     body.data_type  = type;

      const data = await fetchJSON(`${API}/bulk-margin`, {
        method: 'POST',
        body:   JSON.stringify(body)
      });

      if (bulkMarginResult) {
        bulkMarginResult.textContent = `✅ Updated ${data.updated} plans`;
      }
      showToast(`Markup applied to ${data.updated} plans ✅`);
      await load();
      await loadSummary();
    } catch (e) {
      if (bulkMarginResult) bulkMarginResult.textContent = '❌ Failed';
      showToast('Bulk markup failed: ' + e.message, 'danger');
    } finally {
      applyMarginBtn.disabled = false;
    }
  });

  // ── Auto-calculate VTU prices ─────────────────────────
  const handleAutoCalc = async () => {
    const network  = vtu_network?.value;
    const provider = vtu_provider?.value;

    const ok = await confirmAction(
      'Auto-Calculate VTU Prices',
      'Recalculate VTU owner price for all matching plans?\n\nFormula: Cost + (API − Cost) ÷ 2'
    );
    if (!ok) return;

    try {
      if (vtuCalcResult) vtuCalcResult.textContent = '⏳ Calculating…';
      if (autoCalcBtn) autoCalcBtn.disabled = true;
      if (autoCalcVtuBtn) autoCalcVtuBtn.disabled = true;

      const body = {};
      if (network)  body.network_id = Number(network);
      if (provider) body.provider   = provider;

      const data = await fetchJSON(`${API}/auto-calculate`, {
        method: 'POST',
        body:   JSON.stringify(body)
      });

      if (vtuCalcResult) {
        vtuCalcResult.textContent = `✅ Updated ${data.updated} plans`;
      }
      showToast(`VTU prices recalculated for ${data.updated} plans ✅`);
      await load();
    } catch (e) {
      if (vtuCalcResult) vtuCalcResult.textContent = '❌ Failed';
      showToast('Calculation failed: ' + e.message, 'danger');
    } finally {
      if (autoCalcBtn)    autoCalcBtn.disabled    = false;
      if (autoCalcVtuBtn) autoCalcVtuBtn.disabled = false;
    }
  };

  autoCalcBtn?.addEventListener('click', handleAutoCalc);
  autoCalcVtuBtn?.addEventListener('click', handleAutoCalc);

  // ── Copy prices between providers ─────────────────────
  copyPricesBtn?.addEventListener('click', async () => {
    const from    = cp_from?.value;
    const to      = cp_to?.value;
    const network = cp_network?.value;
    const fields  = cp_fields?.value;

    if (!from || !to) {
      showToast('Select both From and To providers', 'warn');
      return;
    }
    if (from === to) {
      showToast('From and To providers must be different', 'warn');
      return;
    }

    // Map field selection to array
    const fieldMap = {
      user:  ['user_price'],
      api:   ['api_user_price'],
      both:  ['user_price', 'api_user_price'],
      all:   ['user_price', 'api_user_price', 'vtu_owner_price']
    };
    const copyFields = fieldMap[fields] || ['user_price', 'api_user_price'];

    const ok = await confirmAction(
      'Copy Prices',
      `Copy ${copyFields.join(' + ')} from ${from} to ${to}?\n\nMatches by: same network + volume + type`
    );
    if (!ok) return;

    try {
      if (copyResult) copyResult.textContent = '⏳ Copying…';
      copyPricesBtn.disabled = true;

      const body = {
        from_provider: from,
        to_provider:   to,
        copy_fields:   copyFields,
        auto_vtu:      !copyFields.includes('vtu_owner_price')
      };
      if (network) body.network_id = Number(network);

      const data = await fetchJSON(`${API}/copy-prices`, {
        method: 'POST',
        body:   JSON.stringify(body)
      });

      if (copyResult) {
        copyResult.textContent = `✅ Updated ${data.updated}, Skipped ${data.skipped}`;
      }
      showToast(data.msg || `Prices copied ✅`);
      await load();
    } catch (e) {
      if (copyResult) copyResult.textContent = '❌ Failed';
      showToast('Copy failed: ' + e.message, 'danger');
    } finally {
      copyPricesBtn.disabled = false;
    }
  });


  // ═══════════════════════════════════════════════════════
  //  EXPORT CSV
  // ═══════════════════════════════════════════════════════
  exportBtn?.addEventListener('click', () => {
    const params = new URLSearchParams();
    if (state.network_id) params.append('network_id', state.network_id);
    if (state.provider)   params.append('provider',   state.provider);

    const url = `${API}/export?${params}`;
    window.open(url, '_blank');
  });


  // ═══════════════════════════════════════════════════════
  //  FILTERS + PAGINATION
  // ═══════════════════════════════════════════════════════
  qEl?.addEventListener('input', debounce(() => {
    state.q    = qEl.value.trim();
    state.page = 1;
    load();
  }, 350));

  networkFilter?.addEventListener('change', () => {
    state.network_id = networkFilter.value;
    state.page = 1;
    load();
  });

  providerFilter?.addEventListener('change', () => {
    state.provider = providerFilter.value;
    state.page = 1;
    load();
  });

  typeFilter?.addEventListener('change', () => {
    state.data_type = typeFilter.value;
    state.page = 1;
    load();
  });

  activeFilter?.addEventListener('change', () => {
    state.active = activeFilter.value;
    state.page = 1;
    load();
  });

  warningsOnly?.addEventListener('change', () => {
    state.warningsOnly = warningsOnly.checked;
    state.page = 1;
    load();
  });

  pageSize?.addEventListener('change', () => {
    state.pageSize = Number(pageSize.value) || 50;
    state.page = 1;
    load();
  });

  sortSelect?.addEventListener('change', () => {
    state.sort = sortSelect.value;
    state.page = 1;
    load();
  });

  prevPage?.addEventListener('click', () => {
    if (state.page > 1) { state.page--; load(); }
  });

  nextPage?.addEventListener('click', () => {
    const max = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (state.page < max) { state.page++; load(); }
  });

  pageInput?.addEventListener('change', () => {
    const max  = Math.max(1, Math.ceil(state.total / state.pageSize));
    state.page = Math.min(Math.max(1, parseInt(pageInput.value || '1', 10)), max);
    load();
  });

  refreshBtn?.addEventListener('click', () => {
    loadSummary();
    load();
  });

  showWarningsBtn?.addEventListener('click', () => switchTab('warnings'));

  warnNetworkFilter?.addEventListener('change', loadWarnings);
  warnProviderFilter?.addEventListener('change', loadWarnings);
  refreshWarningsBtn?.addEventListener('click', loadWarnings);


  // ═══════════════════════════════════════════════════════
  //  MODAL CLOSE + KEYBOARD
  // ═══════════════════════════════════════════════════════
  $$('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => {
      const el = $(btn.getAttribute('data-close'));
      if (el) modalHide(el);
    });
  });

  $$('.modalMask').forEach(mask => {
    mask.addEventListener('click', e => {
      if (e.target === mask) modalHide(mask);
    });
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      $$('.modalMask.show').forEach(m => modalHide(m));
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      qEl?.focus();
      qEl?.select();
    }
  });


  // ═══════════════════════════════════════════════════════
  //  THEME
  // ═══════════════════════════════════════════════════════
  themeBtn?.addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    themeBtn.textContent = next === 'dark' ? '🌙' : '☀️';
    try { localStorage.setItem('theme', next); } catch (_) {}
  });

  try {
    const saved = localStorage.getItem('theme');
    if (saved) {
      document.documentElement.setAttribute('data-theme', saved);
      if (themeBtn) themeBtn.textContent = saved === 'dark' ? '🌙' : '☀️';
    }
  } catch (_) {}


  // ═══════════════════════════════════════════════════════
  //  INIT
  // ═══════════════════════════════════════════════════════
  initTabs();

  (async function init() {
    await loadSummary();
    await load();
  })();

})();
