
// admin/assets/js/pages/247api-plans.js
// ═══════════════════════════════════════════════════════════════════
//  Data Plans Manager — Full Dynamic Pricing Frontend
//  Handles: Plans CRUD, Rules Config, Merges, Bulk Ops, Diagnostics
// ═══════════════════════════════════════════════════════════════════
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const API = '/api/admin/247api-plans';
  const NET = { 1: 'MTN', 2: 'Glo', 3: '9mobile', 4: 'Airtel' };

  // ─── State Store ────────────────────────────────────────
  const state = {
    q: '', network_id: '', data_type: '', active: '', provider: '',
    price_override: '', sync_protected: '', is_fallback: '',
    sort: 'last_updated:desc', page: 1, pageSize: 20, total: 0,
    loading: false, data: [],
    networks: [], datatypes: [], providers: [],
    validProviders: ['VTU 2', 'VTU 3', 'VTU 4'],
    rules: [], merges: [], mergesPage: 1, mergesTotal: 0,
    mergeTempMembers: [], bulkRunning: false, snapshots: [],
    editingProviderPlan: null
  };

  // ─── Element References ─────────────────────────────────
  const qEl              = $('#q');
  const networkEl        = $('#networkFilter');
  const providerEl       = $('#providerFilter');
  const typeEl           = $('#typeFilter');
  const activeEl         = $('#activeFilter');
  const overrideEl       = $('#overrideFilter');
  const protectedEl      = $('#protectedFilter');
  const fallbackEl       = $('#fallbackFilter');
  const pageSizeEl       = $('#pageSize');
  const refreshBtn       = $('#refreshBtn');
  const createBtn        = $('#createBtn');
  const bulkDisableBtn   = $('#bulkDisableBtn');
  const mergeBtn         = $('#mergeBtn');
  const themeBtn         = $('#themeBtn2');
  const loadingEl        = $('#loading');
  const tableEl          = $('#plansTable');
  const statsEl          = $('#stats');
  const pagerStatsEl     = $('#pagerStats');
  const prevPageBtn      = $('#prevPage');
  const nextPageBtn      = $('#nextPage');
  const pageInput        = $('#pageInput');
  const providerStatsEl  = $('#providerStats');

  // Provider Price modal
  const providerModal    = $('#providerModal');
  const provPlanName     = $('#provPlanName');
  const provCurrent      = $('#provCurrent');
  const provNew          = $('#provNew');
  const provConfirm      = $('#provConfirm');
  const provSaveBtn      = $('#provSaveBtn');

  // Create/Edit modal
  const createModal              = $('#createModal');
  const createTitle              = $('#createTitle');
  const createSaveBtn            = $('#createSaveBtn');
  const f_edit_id                = $('#f_edit_id');
  const f_network_id             = $('#f_network_id');
  const f_network_name           = $('#f_network_name');
  const f_provider               = $('#f_provider');
  const f_data_plan              = $('#f_data_plan');
  const f_name                   = $('#f_name');
  const f_volume                 = $('#f_volume');
  const f_data_type              = $('#f_data_type');
  const f_validity               = $('#f_validity');
  const f_provider_price         = $('#f_provider_price');
  const f_confirm_provider_price = $('#f_confirm_provider_price');
  const f_user_price             = $('#f_user_price');
  const f_api_user_price         = $('#f_api_user_price');
  const f_vtu_owner_price        = $('#f_vtu_owner_price');
  const f_auto_vtu               = $('#f_auto_vtu');
  const f_active                 = $('#f_active');
  const f_price_override         = $('#f_price_override');
  const f_sync_protected         = $('#f_sync_protected');

  // Rules Elements
  const r_provider       = $('#rule_provider');
  const r_network        = $('#rule_network');
  const r_type           = $('#rule_type');
  const r_user           = $('#rule_user');
  const r_api            = $('#rule_api');
  const r_vtu            = $('#rule_vtu');
  const saveRuleBtn      = $('#saveRule');
  const rulesTableBody   = $('#rules_rows');

  // Merges elements
  const mergeModal            = $('#mergeModal');
  const mergeTitle            = $('#mergeTitle');
  const mergeSaveBtn          = $('#mergeSaveBtn');
  const m_edit_id             = $('#m_edit_id');
  const m_merge_name          = $('#m_merge_name');
  const m_description         = $('#m_description');
  const m_selected_main_plan  = $('#m_selected_main_plan_id');
  const m_custom_plan_code    = $('#m_custom_plan_code');
  const m_user_price          = $('#m_user_price');
  const m_api_user_price      = $('#m_api_user_price');
  const m_active              = $('#m_active');
  const mergeMembersContainer = $('#mergeMembersContainer');
  const m_add_plan_id         = $('#m_add_plan_id');
  const m_add_priority        = $('#m_add_priority');
  const m_add_member_btn      = $('#m_add_member_btn');
  const createMergeBtn        = $('#createMergeBtn');
  const refreshMergesBtn      = $('#refreshMergesBtn');
  const mergesLoading         = $('#mergesLoading');
  const mergesList            = $('#mergesList');
  const mergesPagerStats      = $('#mergesPagerStats');
  const mergesPrev            = $('#mergesPrev');
  const mergesNext            = $('#mergesNext');
  const mergesPageInput       = $('#mergesPageInput');

  // Bulk operations elements
  const bulkTarget     = $('#bulk_target');
  const bulkActiveEl   = $('#bulk_active');
  const bulkProvider   = $('#bulk_provider');
  const bulkNetworkId  = $('#bulk_network_id');
  const bulkDataType   = $('#bulk_data_type');
  const bulkIds        = $('#bulk_ids');
  const bulkIdsWrap    = $('#bulk_ids_wrap');
  const bulkExecuteBtn = $('#bulkExecuteBtn');
  const bulkResult     = $('#bulkResult');
  const snapshotList   = $('#snapshotList');
  const refreshSnapshotsBtn = $('#refreshSnapshotsBtn');

  // Diagnostics
  const triggerSyncBtn   = $('#triggerSyncBtn');
  const runHealthBtn     = $('#runHealthBtn');
  const warningsTableBody = $('#warnings_rows');

  // Confirm modal
  const confirmModal = $('#confirmModal');
  const confirmTitle = $('#confirmTitle');
  const confirmMsg   = $('#confirmMsg');
  let   confirmYesBtn = $('#confirmYesBtn');

  // Toast
  const toastEl = $('#toast');

  // ─── Helpers ────────────────────────────────────────────
  function show(el)      { el?.classList.remove('hidden'); }
  function hide(el)      { el?.classList.add('hidden'); }
  function modalShow(el) { el?.classList.add('show'); }
  function modalHide(el) { el?.classList.remove('show'); }

  function fmtMoney(v) {
    if (v === null || v === undefined || v === '' || isNaN(Number(v))) return '—';
    return '₦' + Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function escapeHTML(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'
    }[c]));
  }

  function relTime(d) {
    if (!d) return '—';
    const diff = Date.now() - new Date(d).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    return Math.floor(hrs / 24) + 'd ago';
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  function showToast(msg, type = 'ok') {
    CafeUI.notify(msg ?? '', type);
  }

  function providerBadgeStyle(name) {
    const map = {
      'VTU 2': { bg:'rgba(59,130,246,.15)', border:'rgba(59,130,246,.5)', color:'#3b82f6' },
      'VTU 3': { bg:'rgba(245,158,11,.15)', border:'rgba(245,158,11,.5)', color:'#f59e0b' },
      'VTU 4': { bg:'rgba(168,85,247,.15)', border:'rgba(168,85,247,.5)', color:'#a855f7' }
    };
    return map[name] || { bg:'rgba(100,100,100,.15)', border:'rgba(100,100,100,.4)', color:'#6b7280' };
  }

  function calcVtu(providerPrice, apiPrice) {
    const pp = Number(providerPrice), api = Number(apiPrice);
    if (!Number.isFinite(pp) || !Number.isFinite(api) || pp <= 0 || api <= 0) return null;
    return Math.round((pp + (api - pp) / 2) * 100) / 100;
  }

  async function fetchJSON(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    if (res.status === 401) {
      showToast('Session expired — redirecting…', 'danger');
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

  // Confirm dialog
  function confirmAction(title, msg) {
    return new Promise(resolve => {
      if (!confirmModal) {
        resolve(CafeUI.confirm(`${title}\n\n${msg}`));
        return;
      }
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

      $$('[data-close="#confirmModal"]').forEach(btn => {
        btn.addEventListener('click', () => done(false), { once: true });
      });

      confirmModal.addEventListener('click', e => {
        if (e.target === confirmModal) done(false);
      }, { once: true });
    });
  }

  // ═══════════════════════════════════════════════════════
  //  TABS SYSTEM
  // ═══════════════════════════════════════════════════════
  function initTabs() {
    $$('.tab-bar .tab').forEach(tab => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });
  }

  function switchTab(name) {
    $$('.tab-bar .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-content').forEach(c => c.classList.toggle('hidden', c.id !== `tab-${name}`));

    if (name === 'plans')       load().catch(console.error);
    if (name === 'rules')       loadRules().catch(console.error);
    if (name === 'merges')      loadMerges().catch(console.error);
    if (name === 'bulk')        loadSnapshots().catch(console.error);
  }

  // ═══════════════════════════════════════════════════════
  //  META / FILTERS
  // ═══════════════════════════════════════════════════════
  async function loadMeta() {
    try {
      const meta = await fetchJSON(`${API}/meta/distincts`);
      state.networks = meta.networks || [];
      state.datatypes = meta.data_types || [];
      state.providers = meta.providers || [];

      if (networkEl) {
        networkEl.innerHTML = `<option value="">All networks</option>` +
          state.networks.map(n => `<option value="${n.network_id}">${escapeHTML(n.network_name)} (#${n.network_id}) — ${n.count}</option>`).join('');
      }
      if (typeEl) {
        typeEl.innerHTML = `<option value="">All data types</option>` +
          state.datatypes.map(t => t.data_type || '').filter(Boolean).sort()
            .map(t => `<option value="${escapeHTML(t)}">${escapeHTML(t)}</option>`).join('');
      }
      if (providerEl) {
        providerEl.innerHTML = `<option value="">All providers</option>` +
          state.providers.map(p => `<option value="${escapeHTML(p.provider)}">${escapeHTML(p.provider)} (${p.active_plans} active)</option>`).join('');
      }

      renderProviderStats();
    } catch (e) {
      showToast('Meta load failed', 'warn');
    }
  }

  function renderProviderStats() {
    if (!providerStatsEl || !state.providers.length) return;
    const total = state.providers.reduce((s, p) => s + p.total_plans, 0);
    const totalActive = state.providers.reduce((s, p) => s + p.active_plans, 0);
    let html = `
      <div class="stat-card">
        <div class="stat-label">Total Plans</div>
        <div class="stat-value">${total.toLocaleString()}</div>
        <div class="small" style="margin-top:2px;">
          <span class="badge green">${totalActive} active</span>
          <span class="badge red">${total - totalActive} off</span>
        </div>
      </div>`;
    state.providers.forEach(p => {
      const c = providerBadgeStyle(p.provider);
      html += `
        <div class="stat-card" style="cursor:pointer;border-color:${c.border};"
             onclick="document.getElementById('providerFilter').value='${escapeHTML(p.provider)}';document.getElementById('providerFilter').dispatchEvent(new Event('change'));">
          <div class="stat-label">${escapeHTML(p.provider)}</div>
          <div class="stat-value">${p.total_plans}</div>
          <div class="small" style="margin-top:2px;">
            <span style="color:#10b981;">${p.active_plans} on</span>
            <span style="color:#ef4444;margin-left:4px;">${p.inactive_plans} off</span>
          </div>
        </div>`;
    });
    providerStatsEl.innerHTML = html;
  }

  // ═══════════════════════════════════════════════════════
  //  PLANS LOAD & RENDER
  // ═══════════════════════════════════════════════════════
  async function load() {
    if (state.loading) return;
    state.loading = true;
    hide(tableEl);
    show(loadingEl);

    try {
      const params = new URLSearchParams({
        page: state.page, pageSize: state.pageSize, sort: state.sort
      });
      if (state.q) params.append('q', state.q);
      if (state.network_id) params.append('network_id', state.network_id);
      if (state.data_type) params.append('data_type', state.data_type);
      if (state.active !== '') params.append('active', state.active);
      if (state.provider) params.append('provider', state.provider);
      if (state.price_override !== '') params.append('price_override', state.price_override);
      if (state.sync_protected !== '') params.append('sync_protected', state.sync_protected);
      if (state.is_fallback !== '') params.append('is_fallback', state.is_fallback);

      const out = await fetchJSON(`${API}?${params}`);
      state.data = out.data || [];
      state.total = out.total || 0;
      state.page = out.page || state.page;
      render();
    } catch (e) {
      showToast(e.message || 'Load failed', 'danger');
    } finally {
      state.loading = false;
      hide(loadingEl);
      show(tableEl);
    }
  }

  function render() {
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (statsEl) statsEl.textContent = `${state.total.toLocaleString()} plans — Page ${state.page}/${totalPages}`;
    if (pagerStatsEl) pagerStatsEl.textContent = `Showing ${state.data.length} of ${state.total.toLocaleString()}`;
    if (pageInput) pageInput.value = String(state.page);
    if (prevPageBtn) prevPageBtn.disabled = state.page <= 1;
    if (nextPageBtn) nextPageBtn.disabled = state.page >= totalPages;

    if (!tableEl) return;

    tableEl.innerHTML = `
      <thead>
        <tr>
          <th>Updated</th>
          <th>Network</th>
          <th>Name</th>
          <th>Plan Code</th>
          <th>Type</th>
          <th>Volume</th>
          <th>Provider</th>
          <th>Telecom ₦</th>
          <th>Cost ₦</th>
          <th>User ₦</th>
          <th>API ₦</th>
          <th>VTU ₦</th>
          <th>Margin</th>
          <th>Mode</th>
          <th>Lock</th>
          <th>Active</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${state.data.length
          ? state.data.map(row => rowHTML(row)).join('')
          : `<tr><td colspan="17" style="text-align:center;padding:2.5rem;opacity:.5;">No plans found — adjust filters</td></tr>`}
      </tbody>`;

    $$('.js-toggle-active', tableEl).forEach(chk =>
      chk.addEventListener('change', () => toggleActive(chk.dataset.id, chk.dataset.val === 'true')));
    $$('.js-edit-prov', tableEl).forEach(btn =>
      btn.addEventListener('click', () => openProviderModal(btn.dataset.id)));
    $$('.js-save-prices', tableEl).forEach(btn =>
      btn.addEventListener('click', () => saveInlinePrices(btn.dataset.id)));
    $$('.js-edit-full', tableEl).forEach(btn =>
      btn.addEventListener('click', () => openEditModal(btn.dataset.id)));
    $$('.js-delete', tableEl).forEach(btn =>
      btn.addEventListener('click', () => deletePlan(btn.dataset.id)));
  }

  function rowHTML(p) {
    const c = providerBadgeStyle(p.provider);
    const provBadge = `<span style="padding:2px 8px;border-radius:999px;font-size:.72rem;font-weight:700;background:${c.bg};border:1px solid ${c.border};color:${c.color};">${escapeHTML(p.provider || '—')}</span>`;
    const margin = p.user_margin !== null && p.user_margin !== undefined ? Number(p.user_margin) : null;
    const marginColor = margin === null ? '#6b7280' : margin < 0 ? '#ef4444' : margin < 10 ? '#f97316' : '#10b981';

    return `
      <tr data-id="${p.id}">
        <td class="small muted" style="white-space:nowrap;">${relTime(p.last_updated)}</td>
        <td>
          <div><b>${escapeHTML(p.network_name || NET[p.network_id] || '')}</b></div>
          <div class="small muted">#${p.network_id}</div>
        </td>
        <td style="max-width:180px;"><b>${escapeHTML(p.name || '')}</b></td>
        <td class="small">
          <div>Code: <b>${escapeHTML(String(p.data_plan || ''))}</b></div>
          <div class="small muted">ID: ${escapeHTML(String(p.id))}</div>
        </td>
        <td class="small">${escapeHTML(p.data_type || '—')}</td>
        <td class="small">${escapeHTML(p.volume || '—')}</td>
        <td>${provBadge}</td>
        <td>${fmtMoney(p.telecom_price)}</td>
        <td>
          <div>${fmtMoney(p.provider_price)}</div>
          <button class="btn ghost js-edit-prov" data-id="${p.id}" style="margin-top:4px;font-size:.7rem;">✏️ Edit</button>
        </td>
        <td>
          <input class="input js-user-input" data-id="${p.id}" style="width:80px;" type="number" step="0.01" value="${p.user_price ?? ''}" placeholder="user"/>
        </td>
        <td>
          <input class="input js-api-input" data-id="${p.id}" style="width:80px;" type="number" step="0.01" value="${p.api_user_price ?? ''}" placeholder="api"/>
        </td>
        <td>
          <input class="input js-vtu-input" data-id="${p.id}" style="width:80px;" type="number" step="0.01" value="${p.vtu_owner_price ?? ''}" placeholder="vtu"/>
          <button class="btn js-save-prices" data-id="${p.id}" style="font-size:.7rem;margin-top:2px;">✓ Save</button>
        </td>
        <td class="small" style="text-align:center;color:${marginColor};font-weight:600;">${margin !== null ? fmtMoney(margin) : '—'}</td>
        <td>${p.price_override ? '<span class="badge override">MANUAL</span>' : '<span class="badge active">RULE</span>'}</td>
        <td>${p.sync_protected ? '<span class="badge locked">🔒</span>' : '<span class="badge active">🔓</span>'}</td>
        <td>
          <label class="toggle-switch">
            <input type="checkbox" class="js-toggle-active" data-id="${p.id}" data-val="${p.active}" ${p.active ? 'checked' : ''}/>
            <span class="toggle-slider"></span>
          </label>
        </td>
        <td>
          <div class="row" style="gap:4px;">
            <button class="btn ghost js-edit-full" data-id="${p.id}" style="font-size:.72rem;">✏️</button>
            <button class="btn ghost js-delete" data-id="${p.id}" style="font-size:.72rem;border-color:rgba(239,68,68,.4);color:rgba(239,68,68,.9);">🗑</button>
          </div>
        </td>
      </tr>`;
  }

  // Plan Actions
  async function toggleActive(id, currentlyActive) {
    try {
      await fetchJSON(`${API}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !currentlyActive })
      });
      showToast(`Plan ${!currentlyActive ? 'enabled ✅' : 'disabled ❌'}`);
      await load();
    } catch (e) {
      showToast(e.message || 'Toggle failed', 'danger');
      await load();
    }
  }

  async function saveInlinePrices(id) {
    const userInp = $(`.js-user-input[data-id="${id}"]`);
    const apiInp  = $(`.js-api-input[data-id="${id}"]`);
    const vtuInp  = $(`.js-vtu-input[data-id="${id}"]`);

    const body = { price_override: true };
    if (userInp?.value?.trim() !== '') body.user_price     = Number(userInp.value);
    if (apiInp?.value?.trim()  !== '') body.api_user_price = Number(apiInp.value);
    if (vtuInp?.value?.trim()  !== '') body.vtu_owner_price = Number(vtuInp.value);

    if (Object.keys(body).length === 1) {
      showToast('No price entered', 'warn');
      return;
    }

    try {
      await fetchJSON(`${API}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      showToast('Prices saved ✅ (Override enabled)');
      await load();
    } catch (e) {
      showToast(e.message || 'Save failed', 'danger');
    }
  }

  async function deletePlan(id) {
    const plan = state.data.find(x => String(x.id) === String(id));
    const ok = await confirmAction('Delete Plan', `Delete "${plan?.name || id}"?\n\nThis cannot be undone.`);
    if (!ok) return;

    try {
      await fetchJSON(`${API}/${id}`, { method: 'DELETE' });
      showToast('Plan deleted ✅');
      await load();
    } catch (e) {
      showToast(e.message || 'Delete failed', 'danger');
    }
  }

  // Provider Price Modal
  function openProviderModal(id) {
    const plan = state.data.find(x => String(x.id) === String(id));
    if (!plan) return;
    state.editingProviderPlan = plan;
    if (provPlanName) provPlanName.textContent = `${plan.network_name} • ${plan.name} • ${plan.provider} (ID: ${plan.id})`;
    if (provCurrent) provCurrent.value = plan.provider_price ?? '';
    if (provNew) provNew.value = '';
    if (provConfirm) provConfirm.value = '';
    modalShow(providerModal);
    provNew?.focus();
  }

  provSaveBtn?.addEventListener('click', async () => {
    if (!state.editingProviderPlan) return;
    const id = state.editingProviderPlan.id;
    const p1 = Number(provNew?.value);
    const p2 = Number(provConfirm?.value);
    if (!Number.isFinite(p1) || p1 <= 0) return showToast('Enter valid price', 'warn');
    if (p1 !== p2) return showToast('Prices do not match', 'danger');

    try {
      await fetchJSON(`${API}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ provider_price: p1 })
      });
      modalHide(providerModal);
      showToast('Provider cost updated ✅');
      await load();
    } catch (e) {
      showToast(e.message || 'Update failed', 'danger');
    }
  });

  // Create / Edit Modal
  function clearCreateForm() {
    [f_edit_id, f_network_id, f_network_name, f_provider, f_data_plan, f_name, f_volume, f_data_type, f_validity,
     f_provider_price, f_confirm_provider_price, f_user_price, f_api_user_price, f_vtu_owner_price].forEach(el => { if (el) el.value = ''; });
    if (f_active) f_active.value = 'true';
    if (f_auto_vtu) f_auto_vtu.checked = true;
    if (f_price_override) f_price_override.checked = false;
    if (f_sync_protected) f_sync_protected.checked = false;
  }

  f_network_id?.addEventListener('change', function () {
    if (f_network_name) f_network_name.value = NET[this.value] || '';
  });

  f_api_user_price?.addEventListener('input', () => {
    if (!f_auto_vtu?.checked) return;
    const pp = Number(f_provider_price?.value) || 0;
    const api = Number(f_api_user_price?.value) || 0;
    const vtu = calcVtu(pp, api);
    if (vtu !== null && f_vtu_owner_price) f_vtu_owner_price.value = vtu;
  });

  createBtn?.addEventListener('click', () => {
    clearCreateForm();
    if (createTitle) createTitle.textContent = 'Create Plan';
    if (createSaveBtn) createSaveBtn.textContent = 'Create Plan';
    modalShow(createModal);
    f_network_id?.focus();
  });

  async function openEditModal(id) {
    try {
      const plan = state.data.find(p => String(p.id) === String(id));
      if (!plan) return showToast('Plan not found', 'danger');

      clearCreateForm();
      if (createTitle) createTitle.textContent = `Edit Plan — ${plan.name}`;
      if (createSaveBtn) createSaveBtn.textContent = 'Update Plan';
      if (f_edit_id) f_edit_id.value = String(plan.id);
      if (f_network_id) f_network_id.value = plan.network_id || '';
      if (f_network_name) f_network_name.value = plan.network_name || '';
      if (f_provider) f_provider.value = plan.provider || '';
      if (f_data_plan) f_data_plan.value = String(plan.data_plan ?? '');
      if (f_name) f_name.value = plan.name || '';
      if (f_volume) f_volume.value = plan.volume || '';
      if (f_data_type) f_data_type.value = plan.data_type || '';
      if (f_validity) f_validity.value = plan.validity || '';
      if (f_provider_price) f_provider_price.value = plan.provider_price ?? '';
      if (f_confirm_provider_price) f_confirm_provider_price.value = plan.provider_price ?? '';
      if (f_user_price) f_user_price.value = plan.user_price ?? '';
      if (f_api_user_price) f_api_user_price.value = plan.api_user_price ?? '';
      if (f_vtu_owner_price) f_vtu_owner_price.value = plan.vtu_owner_price ?? '';
      if (f_active) f_active.value = plan.active ? 'true' : 'false';
      if (f_price_override) f_price_override.checked = !!plan.price_override;
      if (f_sync_protected) f_sync_protected.checked = !!plan.sync_protected;

      modalShow(createModal);
    } catch (e) {
      showToast('Failed to load plan: ' + e.message, 'danger');
    }
  }

  createSaveBtn?.addEventListener('click', async () => {
    const isEdit = !!(f_edit_id?.value?.trim());
    const editId = f_edit_id?.value?.trim() || null;

    const payload = {
      network_id: f_network_id?.value ? Number(f_network_id.value) : undefined,
      network_name: f_network_name?.value?.trim() || undefined,
      provider: f_provider?.value?.trim() || undefined,
      data_plan: f_data_plan?.value?.trim() || undefined,
      name: f_name?.value?.trim() || undefined,
      volume: f_volume?.value?.trim() || undefined,
      data_type: f_data_type?.value?.trim() || undefined,
      validity: f_validity?.value?.trim() || undefined,
      active: f_active?.value === 'true',
      price_override: f_price_override?.checked ?? false,
      sync_protected: f_sync_protected?.checked ?? false
    };

    if (f_provider_price?.value) payload.provider_price = Number(f_provider_price.value);
    if (f_user_price?.value) payload.user_price = Number(f_user_price.value);
    if (f_api_user_price?.value) payload.api_user_price = Number(f_api_user_price.value);
    if (f_vtu_owner_price?.value) payload.vtu_owner_price = Number(f_vtu_owner_price.value);

    Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);

    try {
      if (isEdit) {
        await fetchJSON(`${API}/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        showToast('Plan updated ✅');
      } else {
        await fetchJSON(API, { method: 'POST', body: JSON.stringify(payload) });
        showToast('Plan created ✅');
      }
      modalHide(createModal);
      await load();
      await loadMeta();
    } catch (e) {
      showToast(e.message || 'Save failed', 'danger');
    }
  });

  // ═══════════════════════════════════════════════════════
  //  PRICING RULES ENGINE
  // ═══════════════════════════════════════════════════════
  async function loadRules() {
    if (!rulesTableBody) return;
    rulesTableBody.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;">Loading...</td></tr>';
    try {
      const r = await fetchJSON(`${API}/rules`);
      state.rules = r.data || [];
      if (!state.rules.length) {
        rulesTableBody.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;">No pricing rules configured yet.</td></tr>';
        return;
      }
      rulesTableBody.innerHTML = state.rules.map(rule => `
        <tr>
          <td>${escapeHTML(rule.provider)}</td>
          <td>${rule.network_id ? `<span class="badge active">${NET[rule.network_id] || rule.network_id}</span>` : '<span class="badge gray">ALL</span>'}</td>
          <td style="font-weight:700;">${escapeHTML(rule.data_type || 'ALL')}</td>
          <td style="color:#10b981;">${rule.user_price_pct}%</td>
          <td>${rule.api_price_pct}%</td>
          <td>${rule.vtu_price_pct ? rule.vtu_price_pct + '%' : '<span class="small muted">AUTO</span>'}</td>
          <td>${rule.priority}</td>
          <td>${rule.active ? '<span class="badge active">ACTIVE</span>' : '<span class="badge inactive">DISABLED</span>'}</td>
          <td style="text-align:right;">
            <button class="btn ghost js-delete-rule" data-id="${rule.id}" style="font-size:.72rem;border-color:rgba(239,68,68,.4);color:rgba(239,68,68,.9);">🗑</button>
          </td>
        </tr>
      `).join('');

      $$('.js-delete-rule', rulesTableBody).forEach(btn => btn.addEventListener('click', async () => {
        const ok = await confirmAction('Delete Rule', 'Remove this pricing rule permanently?');
        if (!ok) return;
        try {
          await fetchJSON(`${API}/rules/${btn.dataset.id}`, { method: 'DELETE' });
          showToast('Rule deleted ✅');
          loadRules();
        } catch (e) { showToast(e.message, 'danger'); }
      }));
    } catch (e) {
      showToast('Rules load failed', 'danger');
    }
  }

  saveRuleBtn?.addEventListener('click', async () => {
    const payload = {
      provider: r_provider.value,
      network_id: r_network.value ? Number(r_network.value) : null,
      data_type: r_type.value.trim() || null,
      user_price_pct: Number(r_user.value),
      api_price_pct: Number(r_api.value),
      vtu_price_pct: r_vtu.value ? Number(r_vtu.value) : null
    };

    if (isNaN(payload.user_price_pct) || isNaN(payload.api_price_pct)) {
      return showToast('User % and API % are required numeric fields', 'warn');
    }

    try {
      await fetchJSON(`${API}/rules`, { method: 'POST', body: JSON.stringify(payload) });
      showToast('Rule saved ✅');
      loadRules();
      r_type.value = ''; r_user.value = ''; r_api.value = ''; r_vtu.value = '';
    } catch (e) {
      showToast(e.message || 'Save rule failed', 'danger');
    }
  });

  // ═══════════════════════════════════════════════════════
  //  MERGES SYSTEM
  // ═══════════════════════════════════════════════════════
  async function loadMerges() {
    show(mergesLoading);
    if (mergesList) mergesList.innerHTML = '';
    try {
      const r = await fetchJSON(`${API}/merges`);
      state.merges = r.data || [];

      if (!state.merges.length) {
        mergesList.innerHTML = `<div style="text-align:center;padding:3rem;opacity:.5;">No merged plan groups yet.<br>Click <b>+ Create Merge Group</b> to start.</div>`;
        return;
      }

      mergesList.innerHTML = state.merges.map(m => {
        const membersHtml = (m.plans || []).filter(p => p && p.id).map(p => `
          <div class="merge-member">
            <b>${escapeHTML(p.name || '—')}</b>
            <span class="small muted">ID: ${p.id} • ${escapeHTML(p.provider)} • ${fmtMoney(p.provider_price)}</span>
          </div>
        `).join('');

        return `
          <div class="merge-card" data-merge-id="${m.id}">
            <div class="merge-head">
              <div style="flex:1;">
                <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap;">
                  <b style="font-size:1.05rem;">${escapeHTML(m.merge_name)}</b>
                  <span class="badge ${m.active ? 'active' : 'inactive'}">${m.active ? 'ACTIVE' : 'INACTIVE'}</span>
                </div>
                <div class="small muted" style="margin-top:2px;">
                  ${escapeHTML(m.description || '')}
                </div>
                <div class="small muted" style="margin-top:2px;">
                  Main Plan Code: <b style="color:var(--accent);">${escapeHTML(String(m.primary_plan_id || '—'))}</b>
                </div>
              </div>
              <button class="btn ghost js-delete-merge" data-id="${m.id}" style="font-size:.8rem;border-color:rgba(239,68,68,.4);color:rgba(239,68,68,.9);">🗑 Dissolve</button>
            </div>
            <div>${membersHtml}</div>
          </div>`;
      }).join('');

      $$('.js-delete-merge', mergesList).forEach(btn => btn.addEventListener('click', async () => {
        const ok = await confirmAction('Dissolve Merge Group', 'Dissolve this merge? Individual plans will remain but the group is removed.');
        if (!ok) return;
        try {
          await fetchJSON(`${API}/merges/${btn.dataset.id}`, { method: 'DELETE' });
          showToast('Merge dissolved ✅');
          loadMerges();
        } catch (e) { showToast(e.message, 'danger'); }
      }));
    } catch (e) {
      showToast('Load merges failed', 'danger');
    } finally {
      hide(mergesLoading);
    }
  }

  refreshMergesBtn?.addEventListener('click', loadMerges);

  function clearMergeForm() {
    [m_edit_id, m_merge_name, m_description, m_selected_main_plan, m_custom_plan_code, m_user_price, m_api_user_price, m_add_plan_id, m_add_priority].forEach(el => { if (el) el.value = ''; });
    if (m_active) m_active.value = 'true';
    state.mergeTempMembers = [];
    renderMergeTempMembers();
  }

  function renderMergeTempMembers() {
    if (!mergeMembersContainer) return;
    if (!state.mergeTempMembers.length) {
      mergeMembersContainer.innerHTML = `<div class="small muted" style="padding:10px;text-align:center;">No members yet — add at least 2 plans below.</div>`;
      return;
    }
    const sorted = [...state.mergeTempMembers].sort((a, b) => a.priority - b.priority);
    mergeMembersContainer.innerHTML = sorted.map((m, i) => `
      <div class="merge-member">
        <div class="priority-badge ${m.priority === 1 ? 'p1' : m.priority === 2 ? 'p2' : 'p3'}">${m.priority}</div>
        <b>${escapeHTML(m.plan_id)}</b>
        <span class="small muted">${escapeHTML(m.label || '')}</span>
        <span data-index="${i}" style="margin-left:auto;cursor:pointer;color:#ef4444;padding:0 6px;font-weight:700;">✕</span>
      </div>
    `).join('');

    $$('[data-index]', mergeMembersContainer).forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.index);
        const sorted2 = [...state.mergeTempMembers].sort((a, b) => a.priority - b.priority);
        const pid = sorted2[idx]?.plan_id;
        state.mergeTempMembers = state.mergeTempMembers.filter(m => m.plan_id !== pid);
        renderMergeTempMembers();
      });
    });
  }

  createMergeBtn?.addEventListener('click', () => {
    clearMergeForm();
    if (mergeTitle) mergeTitle.textContent = 'Create Merge Group';
    if (mergeSaveBtn) mergeSaveBtn.textContent = 'Create Merge Group';
    modalShow(mergeModal);
    m_merge_name?.focus();
  });

  m_add_member_btn?.addEventListener('click', async () => {
    const planId = m_add_plan_id?.value?.trim();
    const priority = parseInt(m_add_priority?.value) || (state.mergeTempMembers.length + 1);
    if (!planId) return showToast('Enter Plan ID', 'warn');
    if (state.mergeTempMembers.some(m => m.plan_id === planId)) return showToast('Already added', 'warn');

    try {
      const data = await fetchJSON(`${API}/${planId}`);
      const plan = data.plan;
      state.mergeTempMembers.push({
        plan_id: String(plan.id),
        priority: priority,
        label: `${plan.name} (${plan.provider} • ${plan.data_plan})`
      });
      renderMergeTempMembers();
      m_add_plan_id.value = ''; m_add_priority.value = '';
    } catch (e) {
      showToast(`Plan ID "${planId}" not found`, 'danger');
    }
  });

  mergeSaveBtn?.addEventListener('click', async () => {
    if (!m_merge_name.value.trim()) return showToast('Merge name required', 'warn');
    if (state.mergeTempMembers.length < 2) return showToast('Add at least 2 plans', 'warn');

    const sorted = [...state.mergeTempMembers].sort((a, b) => a.priority - b.priority);
    const mainPlanId = m_selected_main_plan?.value?.trim() || sorted[0].plan_id;

    const payload = {
      merge_name: m_merge_name.value.trim(),
      description: m_description.value.trim() || null,
      plan_ids: sorted.map(m => Number(m.plan_id)),
      selected_main_plan_id: Number(mainPlanId),
      custom_plan_code: m_custom_plan_code?.value.trim() || null
    };

    try {
      await fetchJSON(`${API}/merges`, { method: 'POST', body: JSON.stringify(payload) });
      showToast('Merge group created ✅');
      modalHide(mergeModal);
      loadMerges();
    } catch (e) {
      showToast(e.message || 'Merge save failed', 'danger');
    }
  });

  // ═══════════════════════════════════════════════════════
  //  BULK ACTIONS PIPELINE
  // ═══════════════════════════════════════════════════════
  bulkTarget?.addEventListener('change', () => {
    bulkIdsWrap?.classList.toggle('hidden', bulkTarget.value !== 'plan');
  });

  bulkExecuteBtn?.addEventListener('click', async () => {
    if (state.bulkRunning) return;
    const target = bulkTarget?.value;
    const action = bulkActiveEl?.value;

    if (!target) return showToast('Select target mode', 'warn');
    if (!action) return showToast('Select action', 'warn');

    // Convert action from legacy "true"/"false" values into named actions
    const actionMap = { 'true': 'enable', 'false': 'disable' };
    const finalAction = actionMap[action] || action;

    const filters = { target };
    if (bulkProvider?.value) filters.provider = bulkProvider.value;
    if (bulkNetworkId?.value) filters.network_id = Number(bulkNetworkId.value);
    if (bulkDataType?.value?.trim()) filters.data_type = bulkDataType.value.trim();
    if (target === 'plan' && bulkIds?.value?.trim()) {
      filters.ids = bulkIds.value.split(',').map(s => s.trim()).filter(Boolean);
    }

    const ok = await confirmAction('Confirm Bulk Action', `Execute "${finalAction}" on selected plans?`);
    if (!ok) return;

    state.bulkRunning = true;
    if (bulkResult) bulkResult.textContent = '⏳ Processing…';
    bulkExecuteBtn.disabled = true;

    try {
      const data = await fetchJSON(`${API}/bulk-action`, {
        method: 'POST',
        body: JSON.stringify({ filters, action: finalAction })
      });
      const msg = `✅ Bulk action completed — updated ${data.updated} plans`;
      if (bulkResult) bulkResult.textContent = msg;
      showToast(msg);
      await load();
      await loadSnapshots();
    } catch (e) {
      if (bulkResult) bulkResult.textContent = '❌ ' + e.message;
      showToast('Bulk action failed: ' + e.message, 'danger');
    } finally {
      state.bulkRunning = false;
      bulkExecuteBtn.disabled = false;
    }
  });

  $$('.quick-bulk').forEach(btn => btn.addEventListener('click', async () => {
    const filters = { target: btn.dataset.target };
    if (btn.dataset.provider) filters.provider = btn.dataset.provider;
    if (btn.dataset.network) filters.network_id = Number(btn.dataset.network);
    const action = btn.dataset.active === 'true' ? 'enable' : 'disable';

    const ok = await confirmAction('Quick Bulk Action', `${action.toUpperCase()} plans matching this filter?`);
    if (!ok) return;

    try {
      const data = await fetchJSON(`${API}/bulk-action`, {
        method: 'POST',
        body: JSON.stringify({ filters, action })
      });
      showToast(`✅ Updated ${data.updated} plans`);
      await load();
    } catch (e) { showToast(e.message, 'danger'); }
  }));

  // Snapshots
  async function loadSnapshots() {
    try {
      const data = await fetchJSON(`${API}/bulk-action/snapshots?limit=10`).catch(() => ({ data: [] }));
      state.snapshots = data.data || [];
      renderSnapshots();
    } catch (_) {}
  }

  function renderSnapshots() {
    if (!snapshotList) return;
    if (!state.snapshots.length) {
      snapshotList.innerHTML = `<div class="small muted" style="opacity:.5;padding:8px;">No undo history yet.</div>`;
      return;
    }
    snapshotList.innerHTML = state.snapshots.map(snap => `
      <div class="snapshot-item">
        <div>
          <div class="small"><b>${escapeHTML(snap.action_name)}</b></div>
          <div class="small muted">${escapeHTML(snap.description || '')}</div>
          <div class="small muted">${relTime(snap.created_at)} • ${snap.affected} plans</div>
        </div>
        <button class="btn ghost js-undo" data-id="${snap.id}" style="color:#f97316;border-color:rgba(249,115,22,.4);">↩️ Undo</button>
      </div>
    `).join('');

    $$('.js-undo', snapshotList).forEach(btn => btn.addEventListener('click', async () => {
      const ok = await confirmAction('Undo Bulk Action', 'Restore plans to their previous state?');
      if (!ok) return;
      try {
        await fetchJSON(`${API}/bulk-action/undo`, {
          method: 'POST',
          body: JSON.stringify({ snapshotId: btn.dataset.id })
        });
        showToast('Restored ✅');
        await load();
        await loadSnapshots();
      } catch (e) { showToast(e.message, 'danger'); }
    }));
  }

  refreshSnapshotsBtn?.addEventListener('click', loadSnapshots);

  // ═══════════════════════════════════════════════════════
  //  DIAGNOSTICS ENGINE
  // ═══════════════════════════════════════════════════════
  triggerSyncBtn?.addEventListener('click', async () => {
    try {
      await fetchJSON(`${API}/sync-manual`, { method: 'POST' });
      showToast('Sync job triggered in background ✅', 'info');
    } catch (e) {
      showToast(e.message || 'Sync trigger failed', 'danger');
    }
  });

  runHealthBtn?.addEventListener('click', async () => {
    if (!warningsTableBody) return;
    warningsTableBody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:2rem;">Running diagnostics...</td></tr>';
    try {
      const data = await fetchJSON(`${API}/diagnostics`);
      if (!data.all_warnings?.length) {
        warningsTableBody.innerHTML = '<tr><td colspan="7" style="color:#10b981;text-align:center;padding:2rem;font-weight:700;">✅ All plans check out. Zero warnings.</td></tr>';
        showToast('Pricing Health: All Solid ✅', 'ok');
        return;
      }
      warningsTableBody.innerHTML = data.all_warnings.map(w => `
        <tr class="has-warning">
          <td style="font-weight:700;">${escapeHTML(w.name)}</td>
          <td>${escapeHTML(w.provider)}</td>
          <td>${fmtMoney(w.telecom_price)}</td>
          <td>${fmtMoney(w.provider_price)}</td>
          <td style="color:#ef4444;font-weight:700;">${fmtMoney(w.user_price)}</td>
          <td>${fmtMoney(w.api_user_price)}</td>
          <td>${(w.warnings || []).map(x => `<span class="badge locked" style="margin-right:4px;">${x}</span>`).join('')}</td>
        </tr>
      `).join('');
      showToast(`⚠️ ${data.total_plans_with_warnings} plans flagged with warnings`, 'warn');
    } catch (e) {
      showToast('Diagnostics failed: ' + e.message, 'danger');
    }
  });

  // ═══════════════════════════════════════════════════════
  //  FILTERS & PAGINATION
  // ═══════════════════════════════════════════════════════
  qEl?.addEventListener('input', debounce(() => { state.q = qEl.value.trim(); state.page = 1; load(); }, 350));
  networkEl?.addEventListener('change', () => { state.network_id = networkEl.value; state.page = 1; load(); });
  typeEl?.addEventListener('change', () => { state.data_type = typeEl.value; state.page = 1; load(); });
  activeEl?.addEventListener('change', () => { state.active = activeEl.value; state.page = 1; load(); });
  providerEl?.addEventListener('change', () => { state.provider = providerEl.value; state.page = 1; load(); });
  overrideEl?.addEventListener('change', () => { state.price_override = overrideEl.value; state.page = 1; load(); });
  protectedEl?.addEventListener('change', () => { state.sync_protected = protectedEl.value; state.page = 1; load(); });
  fallbackEl?.addEventListener('change', () => { state.is_fallback = fallbackEl.value; state.page = 1; load(); });
  pageSizeEl?.addEventListener('change', () => { state.pageSize = Number(pageSizeEl.value) || 20; state.page = 1; load(); });

  refreshBtn?.addEventListener('click', () => { loadMeta(); load(); });
  prevPageBtn?.addEventListener('click', () => { if (state.page > 1) { state.page--; load(); } });
  nextPageBtn?.addEventListener('click', () => {
    const max = Math.max(1, Math.ceil(state.total / state.pageSize));
    if (state.page < max) { state.page++; load(); }
  });

  bulkDisableBtn?.addEventListener('click', () => switchTab('bulk'));
  mergeBtn?.addEventListener('click', () => switchTab('merges'));

  // Modal close handlers
  $$('[data-close]').forEach(btn => btn.addEventListener('click', () => {
    const el = $(btn.getAttribute('data-close'));
    if (el) modalHide(el);
  }));
  $$('.modalMask').forEach(mask => mask.addEventListener('click', e => {
    if (e.target === mask) modalHide(mask);
  }));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $$('.modalMask.show').forEach(m => modalHide(m));
  });

  // Theme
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
    try {
      await loadMeta();
    } catch (e) {
      showToast('Meta load failed: ' + e.message, 'warn');
    }
    await load();
  })();

})();
