// 
// ═══════════════════════════════════════════════════════════════════
//  Provider Sync Page — Full JavaScript
//
//  Features:
//  • Fetch live plans from VTU2/VTU3
//  • Compare with your DB (matched, changed, new, disabled)
//  • Import single or bulk plans with markup settings
//  • Cross-provider comparison view
//  • Price change notifications
//  • Sync log history
//  • Provider status cards with ping
//  • Scheduler status bar
// ═══════════════════════════════════════════════════════════════════
(() => {
  'use strict';

  // ─── Helpers ──────────────────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const API      = '/api/admin/provider-sync';
  const PLANS_API = '/api/admin/247api-plans';

  const NET = { 1: 'MTN', 2: 'Glo', 3: '9mobile', 4: 'Airtel' };

  // ─── State ────────────────────────────────────────────
  const state = {
    providers:         [],
    scheduler:         null,
    fetchResults:      null,
    fetchFilter:       'all',
    compareResults:    null,
    notifications:     [],
    notifCount:        0,
    log:               [],
    logTotal:          0,
    logOffset:         0,
    logProvider:       '',
    importProvider:    '',
    importPlanId:      '',
    importProviderPrice: 0,
    bulkNewPlans:      []
  };

  // ─── DOM refs ─────────────────────────────────────────
  const syncAllBtn       = $('#syncAllBtn');
  const pingAllBtn       = $('#pingAllBtn');
  const providerCards    = $('#providerCards');
  const schedulerStatus  = $('#schedulerStatus');
  const lastSyncTime     = $('#lastSyncTime');
  const nextSyncTime     = $('#nextSyncTime');
  const totalRuns        = $('#totalRuns');
  const fetchProvider    = $('#fetchProvider');
  const fetchNetwork     = $('#fetchNetwork');
  const fetchPlansBtn    = $('#fetchPlansBtn');
  const fetchLoading     = $('#fetchLoading');
  const fetchSummary     = $('#fetchSummary');
  const fetchFilterBar   = $('#fetchFilterBar');
  const fetchResults     = $('#fetchResults');
  const fetchResultsLoading = $('#fetchResultsLoading');
  const importAllWrap    = $('#importAllWrap');
  const importAllNewBtn  = $('#importAllNewBtn');
  const compareNetwork   = $('#compareNetwork');
  const compareBtn       = $('#compareBtn');
  const compareLoading   = $('#compareLoading');
  const compareResults   = $('#compareResults');
  const notifBell        = $('#notifBell');
  const notifCount       = $('#notifCount');
  const notifsList       = $('#notifsList');
  const notifsLoading    = $('#notifsLoading');
  const markAllReadBtn   = $('#markAllReadBtn');
  const dismissAllBtn    = $('#dismissAllBtn');
  const refreshNotifsBtn = $('#refreshNotifsBtn');
  const logTable         = $('#logTable');
  const logLoading       = $('#logLoading');
  const logStats         = $('#logStats');
  const logPrev          = $('#logPrev');
  const logNext          = $('#logNext');
  const logProviderFilter= $('#logProviderFilter');
  const refreshLogBtn    = $('#refreshLogBtn');
  const notifModal       = $('#notifModal');
  const notifModalList   = $('#notifModalList');
  const notifMarkAllBtn  = $('#notifMarkAllBtn');
  const toastEl          = $('#toast');
  const confirmModal     = $('#confirmModal');
  const confirmTitle     = $('#confirmTitle');
  const confirmMsg       = $('#confirmMsg');
  let   confirmYesBtn    = $('#confirmYesBtn');
  const themeBtn         = $('#themeBtn');

  // Import modal
  const importModal      = $('#importModal');
  const importTitle      = $('#importTitle');
  const importPlanInfo   = $('#importPlanInfo');
  const imp_provider     = $('#imp_provider');
  const imp_plan_id      = $('#imp_plan_id');
  const imp_provider_price = $('#imp_provider_price');
  const imp_show_provider_price = $('#imp_show_provider_price');
  const imp_user_price   = $('#imp_user_price');
  const imp_api_price    = $('#imp_api_price');
  const imp_vtu_price    = $('#imp_vtu_price');
  const imp_active       = $('#imp_active');
  const importSaveBtn    = $('#importSaveBtn');
  const importPricePreview = $('#importPricePreview');
  const importPricePreviewContent = $('#importPricePreviewContent');

  // Import bulk modal
  const importBulkModal  = $('#importBulkModal');
  const importBulkInfo   = $('#importBulkInfo');
  const bulk_method      = $('#bulk_method');
  const bulk_user_markup = $('#bulk_user_markup');
  const bulk_api_markup  = $('#bulk_api_markup');
  const bulk_active      = $('#bulk_active');
  const bulk_markup_hint = $('#bulk_markup_hint');
  const importBulkSaveBtn= $('#importBulkSaveBtn');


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

  function providerBadgeStyle(name) {
    const map = {
      'VTU 2': { bg:'rgba(59,130,246,.15)',  border:'rgba(59,130,246,.5)',  color:'#3b82f6' },
      'VTU 3': { bg:'rgba(245,158,11,.15)',  border:'rgba(245,158,11,.5)', color:'#f59e0b' },
      'VTU 4': { bg:'rgba(168,85,247,.15)',  border:'rgba(168,85,247,.5)', color:'#a855f7' }
    };
    return map[name] || { bg:'rgba(100,100,100,.15)', border:'rgba(100,100,100,.4)', color:'#6b7280' };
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

    if (name === 'notifications') loadNotifications();
    if (name === 'log') loadSyncLog();
  }


  // ═══════════════════════════════════════════════════════
  //  LOAD PROVIDERS + SCHEDULER STATUS
  // ═══════════════════════════════════════════════════════
  async function loadProviders() {
    try {
      const data = await fetchJSON(`${API}/providers`);
      state.providers = data.providers || [];
      state.scheduler = data.scheduler || null;

      renderProviderCards();
      renderSchedulerStatus();
      populateProviderSelects();
    } catch (e) {
      showToast('Failed to load providers: ' + e.message, 'danger');
    }
  }

  function renderProviderCards() {
    if (!providerCards) return;

    if (!state.providers.length) {
      providerCards.innerHTML = `
        <div class="card" style="padding:20px;opacity:.5;">
          No providers configured
        </div>`;
      return;
    }

    providerCards.innerHTML = state.providers.map(p => {
      const bc = providerBadgeStyle(p.providerName);
      const online = p.is_online === true ? 'online' :
                     p.is_online === false ? 'offline' : 'unknown';
      const onlineLabel = online === 'online' ? '✅ Online' :
                          online === 'offline' ? '❌ Offline' : '❓ Unknown';
      const counts = p.plan_counts || {};

      return `
        <div class="provider-card" style="flex:1;min-width:260px;border-color:${bc.border};">
          <div class="prov-head">
            <div>
              <span class="prov-name" style="color:${bc.color};">
                ${escapeHTML(p.providerName)}
              </span>
              <span class="small muted" style="margin-left:6px;">
                (${escapeHTML(p.displayName)})
              </span>
            </div>
            <span class="status-badge ${online}">${onlineLabel}</span>
          </div>

          <div class="prov-stats">
            <div class="prov-stat">
              <div class="val">${counts.total || 0}</div>
              <div class="lbl">Total Plans</div>
            </div>
            <div class="prov-stat">
              <div class="val" style="color:#10b981;">${counts.active_count || 0}</div>
              <div class="lbl">Active</div>
            </div>
            <div class="prov-stat">
              <div class="val" style="color:#ef4444;">${counts.inactive_count || 0}</div>
              <div class="lbl">Inactive</div>
            </div>
            <div class="prov-stat">
              <div class="val" style="color:#f97316;">${counts.provider_disabled || 0}</div>
              <div class="lbl">Provider Off</div>
            </div>
          </div>

          <div class="small muted" style="margin-top:8px;">
            Last synced: ${relTime(p.last_synced_at)}
            ${p.last_ping_at ? ` • Pinged: ${relTime(p.last_ping_at)}` : ''}
          </div>

          <div class="row" style="gap:6px;margin-top:8px;">
            <button class="btn ghost js-ping-provider"
                    data-provider="${escapeHTML(p.providerName)}"
                    style="font-size:.78rem;">
              📡 Ping
            </button>
            <button class="btn ghost js-sync-provider"
                    data-provider="${escapeHTML(p.providerName)}"
                    style="font-size:.78rem;">
              🔄 Sync
            </button>
            <button class="btn ghost js-fetch-provider"
                    data-provider="${escapeHTML(p.providerName)}"
                    style="font-size:.78rem;">
              🔍 Fetch Plans
            </button>
          </div>
        </div>`;
    }).join('');

    // Bind actions
    $$('.js-ping-provider', providerCards).forEach(btn =>
      btn.addEventListener('click', () => pingProvider(btn.dataset.provider)));

    $$('.js-sync-provider', providerCards).forEach(btn =>
      btn.addEventListener('click', () => syncOneProvider(btn.dataset.provider)));

    $$('.js-fetch-provider', providerCards).forEach(btn => {
      btn.addEventListener('click', () => {
        if (fetchProvider) fetchProvider.value = btn.dataset.provider;
        switchTab('fetch');
        fetchLivePlans();
      });
    });
  }

  function renderSchedulerStatus() {
    const s = state.scheduler;
    if (!s) {
      if (schedulerStatus) schedulerStatus.textContent = 'Not available';
      return;
    }

    if (schedulerStatus) {
      schedulerStatus.textContent = s.isStarted
        ? `Every ${s.intervalHours}h ✅`
        : 'Stopped ❌';
    }
    if (lastSyncTime) lastSyncTime.textContent = relTime(s.lastRunAt);
    if (nextSyncTime) nextSyncTime.textContent = relTime(s.nextRunAt);
    if (totalRuns)    totalRuns.textContent     = s.totalRunCount || 0;
  }

  function populateProviderSelects() {
    const opts = state.providers.map(p =>
      `<option value="${escapeHTML(p.providerName)}">${escapeHTML(p.providerName)} (${escapeHTML(p.displayName)})</option>`
    ).join('');

    if (fetchProvider) {
      fetchProvider.innerHTML = `<option value="">— Select provider —</option>` + opts;
    }
    if (logProviderFilter) {
      logProviderFilter.innerHTML = `<option value="">All providers</option>` + opts;
    }
  }


  // ═══════════════════════════════════════════════════════
  //  PING + SYNC
  // ═══════════════════════════════════════════════════════
  async function pingProvider(name) {
    showToast(`Pinging ${name}…`, 'info');
    try {
      const data = await fetchJSON(`${API}/providers/${encodeURIComponent(name)}/ping`);
      if (data.online) {
        showToast(`${name}: Online ✅ (${data.latencyMs}ms)`);
      } else {
        showToast(`${name}: Offline ❌ — ${data.error}`, 'danger');
      }
      await loadProviders();
    } catch (e) {
      showToast(`Ping failed: ${e.message}`, 'danger');
    }
  }

  async function pingAll() {
    showToast('Pinging all providers…', 'info');
    for (const p of state.providers) {
      await pingProvider(p.providerName);
    }
  }

  async function syncOneProvider(name) {
    const ok = await confirmAction(
      'Sync Provider',
      `Sync all plans from ${name}? This will check for price changes.`
    );
    if (!ok) return;

    showToast(`Syncing ${name}…`, 'info');
    try {
      const data = await fetchJSON(`${API}/sync-now/${encodeURIComponent(name)}`, {
        method: 'POST',
        body: JSON.stringify({})
      });

      const r = data.result;
      if (r?.success) {
        showToast(
          `${name} synced: ${r.plans_checked} checked, ${r.plans_changed} changed, ${r.plans_new} new`
        );
      } else {
        showToast(`${name} sync completed with issues`, 'warn');
      }
      await loadProviders();
      await loadNotifCount();
    } catch (e) {
      showToast(`Sync failed: ${e.message}`, 'danger');
    }
  }

  async function syncAll() {
    const ok = await confirmAction(
      'Sync All Providers',
      'Sync ALL providers now? This checks prices and creates notifications.'
    );
    if (!ok) return;

    showToast('Syncing all providers…', 'info');
    try {
      const data = await fetchJSON(`${API}/sync-now`, {
        method: 'POST',
        body: JSON.stringify({ background: false })
      });
      showToast(
        `Sync complete: ${data.status?.lastRunResult?.total_changed || 0} price changes found`
      );
      await loadProviders();
      await loadNotifCount();
    } catch (e) {
      showToast(`Sync failed: ${e.message}`, 'danger');
    }
  }


  // ═══════════════════════════════════════════════════════
  //  FETCH LIVE PLANS FROM PROVIDER
  // ═══════════════════════════════════════════════════════
  async function fetchLivePlans() {
    const provider  = fetchProvider?.value;
    const networkId = fetchNetwork?.value || '';

    if (!provider) {
      showToast('Select a provider first', 'warn');
      return;
    }

    show(fetchLoading);
    show(fetchResultsLoading);
    hide(fetchSummary);
    hide(fetchFilterBar);
    if (fetchResults) fetchResults.innerHTML = '';

    try {
      let url = `${API}/fetch/${encodeURIComponent(provider)}`;
      if (networkId) url += `?networkId=${networkId}`;

      const data = await fetchJSON(url);
      state.fetchResults = data;
      state.fetchFilter  = 'all';

      renderFetchSummary(data.summary);
      renderFetchResults(data.plans);

      show(fetchSummary);
      show(fetchFilterBar);

      // Show import all button if there are new plans
      const newCount = data.summary.new_plans || 0;
      state.bulkNewPlans = data.plans.filter(p => p.display_status === 'new');

      if (newCount > 0 && importAllWrap) {
        show(importAllWrap);
        importAllNewBtn.textContent = `➕ Import All ${newCount} New Plans`;
      } else {
        hide(importAllWrap);
      }

    } catch (e) {
      showToast('Failed to fetch plans: ' + e.message, 'danger');
      if (fetchResults) {
        fetchResults.innerHTML = `
          <div style="text-align:center;padding:2rem;color:#ef4444;">
            ❌ ${escapeHTML(e.message)}
          </div>`;
      }
    } finally {
      hide(fetchLoading);
      hide(fetchResultsLoading);
    }
  }

  function renderFetchSummary(summary) {
    if (!summary) return;
    const s = id => $(`#${id}`);
    if (s('s_total'))         s('s_total').textContent         = summary.total_provider_plans || 0;
    if (s('s_matched'))       s('s_matched').textContent       = summary.matched || 0;
    if (s('s_changed'))       s('s_changed').textContent       = summary.price_changed || 0;
    if (s('s_new'))           s('s_new').textContent           = summary.new_plans || 0;
    if (s('s_disabled'))      s('s_disabled').textContent      = summary.provider_disabled || 0;
    if (s('s_notInProvider')) s('s_notInProvider').textContent  = summary.not_in_provider || 0;
  }

  function renderFetchResults(plans) {
    if (!fetchResults || !plans) return;

    // Apply filter
    const filtered = state.fetchFilter === 'all'
      ? plans
      : plans.filter(p => p.display_status === state.fetchFilter);

    if (!filtered.length) {
      fetchResults.innerHTML = `
        <div style="text-align:center;padding:2rem;opacity:.5;">
          No plans match the current filter
        </div>`;
      return;
    }

    let html = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Plan ID</th>
              <th>Name</th>
              <th>Network</th>
              <th>Volume</th>
              <th>Type</th>
              <th>Validity</th>
              <th>Provider ₦</th>
              <th>Your ₦</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>`;

    filtered.forEach(item => {
      const plan     = item.providerPlan || {};
      const dbPlan   = item.dbPlan || {};
      const status   = item.display_status;

      const statusLabels = {
        matched:           '✅ Matched',
        price_changed:     '🔄 Price Changed',
        new:               '➕ Not Added',
        provider_disabled: '❌ Provider Off',
        not_in_provider:   '👻 Not In Provider'
      };

      const priceChangeHtml = status === 'price_changed'
        ? `<div class="small price-diff ${item.changeAmount > 0 ? 'up' : 'down'}">
             ${item.changeAmount > 0 ? '↑' : '↓'} ${fmtMoney(Math.abs(item.changeAmount))}
           </div>`
        : '';

      const yourPrice = dbPlan?.user_price
        ? fmtMoney(dbPlan.user_price)
        : '<span class="small muted">—</span>';

      let actionsHtml = '';
      if (status === 'new') {
        actionsHtml = `
          <button class="btn primary js-import"
                  data-provider="${escapeHTML(plan.provider_name)}"
                  data-plan-id="${escapeHTML(plan.provider_plan_id)}"
                  data-price="${plan.provider_price || 0}"
                  data-name="${escapeHTML(plan.plan_name || '')}"
                  data-volume="${escapeHTML(plan.volume || '')}"
                  data-type="${escapeHTML(plan.data_type || '')}"
                  data-validity="${escapeHTML(plan.validity || '')}"
                  data-network="${escapeHTML(plan.network_name || '')}"
                  style="font-size:.72rem;">
            ➕ Import
          </button>`;
      } else if (status === 'price_changed') {
        actionsHtml = `
          <button class="btn ghost js-update-price"
                  data-id="${escapeHTML(String(dbPlan?.id || ''))}"
                  data-new-price="${item.newPrice || 0}"
                  style="font-size:.72rem;">
            🔄 Update Price
          </button>`;
      } else if (status === 'provider_disabled') {
        actionsHtml = `
          <button class="btn ghost js-deactivate"
                  data-id="${escapeHTML(String(dbPlan?.id || ''))}"
                  style="font-size:.72rem;color:#ef4444;">
            ❌ Deactivate
          </button>`;
      } else if (status === 'matched') {
        actionsHtml = `<span class="small muted">No action needed</span>`;
      }

      html += `
        <tr>
          <td class="small">${escapeHTML(String(plan.provider_plan_id || dbPlan?.id || ''))}</td>
          <td><b>${escapeHTML(plan.plan_name || dbPlan?.name || '')}</b></td>
          <td class="small">${escapeHTML(plan.network_name || dbPlan?.network_name || '')}</td>
          <td class="small">${escapeHTML(plan.volume || dbPlan?.volume || '—')}</td>
          <td class="small">${escapeHTML(plan.data_type || dbPlan?.data_type || '—')}</td>
          <td class="small">${escapeHTML(plan.validity || dbPlan?.validity || '—')}</td>
          <td>
            ${fmtMoney(plan.provider_price || dbPlan?.provider_price)}
            ${priceChangeHtml}
          </td>
          <td>${yourPrice}</td>
          <td>
            <span class="plan-status ${status}">
              ${statusLabels[status] || status}
            </span>
          </td>
          <td>${actionsHtml}</td>
        </tr>`;
    });

    html += `</tbody></table></div>`;
    fetchResults.innerHTML = html;

    // Bind actions
    $$('.js-import', fetchResults).forEach(btn =>
      btn.addEventListener('click', () => openImportModal(btn.dataset)));

    $$('.js-update-price', fetchResults).forEach(btn =>
      btn.addEventListener('click', () => updateProviderPrice(btn.dataset.id, btn.dataset.newPrice)));

    $$('.js-deactivate', fetchResults).forEach(btn =>
      btn.addEventListener('click', () => deactivatePlan(btn.dataset.id)));
  }


  // ─── Fetch filter buttons ─────────────────────────────
  $$('.fetch-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.fetchFilter = btn.dataset.filter;
      $$('.fetch-filter-btn').forEach(b =>
        b.classList.toggle('active', b === btn));
      if (state.fetchResults) {
        renderFetchResults(state.fetchResults.plans);
      }
    });
  });


  // ═══════════════════════════════════════════════════════
  //  IMPORT SINGLE PLAN
  // ═══════════════════════════════════════════════════════
  function openImportModal(data) {
    state.importProvider      = data.provider;
    state.importPlanId        = data.planId;
    state.importProviderPrice = Number(data.price) || 0;

    if (importTitle) {
      importTitle.textContent = `Import: ${data.name || data.planId}`;
    }

    if (importPlanInfo) {
      importPlanInfo.innerHTML = `
        <div><b>${escapeHTML(data.name || '')}</b></div>
        <div class="small muted">
          ${escapeHTML(data.network || '')} •
          ${escapeHTML(data.volume || '')} •
          ${escapeHTML(data.type || '')} •
          ${escapeHTML(data.validity || '')}
        </div>
        <div class="small muted">
          Provider: ${escapeHTML(data.provider)} •
          Plan ID: ${escapeHTML(data.planId)}
        </div>`;
    }

    if (imp_provider)          imp_provider.value          = data.provider;
    if (imp_plan_id)           imp_plan_id.value           = data.planId;
    if (imp_provider_price)    imp_provider_price.value    = data.price;
    if (imp_show_provider_price) imp_show_provider_price.value = fmtMoney(data.price);
    if (imp_user_price)        imp_user_price.value        = '';
    if (imp_api_price)         imp_api_price.value         = '';
    if (imp_vtu_price)         imp_vtu_price.value         = '';

    modalShow(importModal);
    imp_user_price?.focus();
  }

  // Auto-calculate VTU price when API price changes
  imp_api_price?.addEventListener('input', () => {
    const pp  = state.importProviderPrice;
    const api = Number(imp_api_price.value) || 0;

    if (pp > 0 && api > 0) {
      const vtu = Math.round((pp + (api - pp) / 2) * 100) / 100;
      if (imp_vtu_price) imp_vtu_price.value = vtu;

      if (importPricePreview && importPricePreviewContent) {
        importPricePreview.style.display = 'block';
        const userP  = Number(imp_user_price?.value) || 0;
        const margin = userP > 0 ? userP - pp : 0;

        importPricePreviewContent.innerHTML = `
          <div class="small">
            Provider: ${fmtMoney(pp)} →
            VTU Owner: ${fmtMoney(vtu)} →
            API: ${fmtMoney(api)}
            ${userP > 0 ? ` → User: ${fmtMoney(userP)}` : ''}
            ${margin > 0 ? ` • Margin: ${fmtMoney(margin)}` : ''}
          </div>`;
      }
    }
  });

  imp_user_price?.addEventListener('input', () => {
    imp_api_price?.dispatchEvent(new Event('input'));
  });

  importSaveBtn?.addEventListener('click', async () => {
    const provider  = imp_provider?.value;
    const planId    = imp_plan_id?.value;
    const userPrice = imp_user_price?.value?.trim();
    const apiPrice  = imp_api_price?.value?.trim();
    const vtuPrice  = imp_vtu_price?.value?.trim();
    const active    = imp_active?.value === 'true';

    if (!provider || !planId) {
      showToast('Missing plan info', 'danger');
      return;
    }

    const body = {
      provider,
      provider_plan_id: planId,
      active
    };

    if (userPrice) body.user_price     = Number(userPrice);
    if (apiPrice)  body.api_user_price = Number(apiPrice);
    if (vtuPrice)  body.vtu_owner_price = Number(vtuPrice);

    try {
      await fetchJSON(`${API}/import`, {
        method: 'POST',
        body: JSON.stringify(body)
      });
      modalHide(importModal);
      showToast('Plan imported successfully ✅');
      if (state.fetchResults) fetchLivePlans();
      await loadProviders();
    } catch (e) {
      showToast('Import failed: ' + e.message, 'danger');
    }
  });


  // ═══════════════════════════════════════════════════════
  //  IMPORT ALL NEW PLANS (BULK)
  // ═══════════════════════════════════════════════════════
  importAllNewBtn?.addEventListener('click', () => {
    if (!state.bulkNewPlans.length) {
      showToast('No new plans to import', 'warn');
      return;
    }

    if (importBulkInfo) {
      importBulkInfo.innerHTML = `
        <b>${state.bulkNewPlans.length} new plans</b> from
        <b>${state.fetchResults?.provider || '?'}</b> will be imported.
        <div class="small muted" style="margin-top:4px;">
          Each plan's user/API price will be calculated using the markup below.
        </div>`;
    }

    modalShow(importBulkModal);
    bulk_user_markup?.focus();
  });

  bulk_method?.addEventListener('change', () => {
    if (bulk_markup_hint) {
      bulk_markup_hint.textContent = bulk_method.value === 'percent'
        ? 'Add X% to provider price'
        : 'Add flat ₦X to provider price';
    }
  });

  importBulkSaveBtn?.addEventListener('click', async () => {
    const provider   = state.fetchResults?.provider;
    const method     = bulk_method?.value || 'percent';
    const userMarkup = Number(bulk_user_markup?.value) || 0;
    const apiMarkup  = Number(bulk_api_markup?.value)  || 0;
    const active     = bulk_active?.value === 'true';

    if (!provider || !state.bulkNewPlans.length) {
      showToast('No plans to import', 'warn');
      return;
    }

    if (!userMarkup) {
      showToast('Enter a user price markup', 'warn');
      return;
    }

    const plans = state.bulkNewPlans.map(item => {
      const plan = item.providerPlan || {};
      const pp   = Number(plan.provider_price) || 0;

      let userPrice, apiPrice;
      if (method === 'percent') {
        userPrice = Math.round(pp * (1 + userMarkup / 100) * 100) / 100;
        apiPrice  = Math.round(pp * (1 + (apiMarkup || userMarkup) / 100) * 100) / 100;
      } else {
        userPrice = Math.round((pp + userMarkup) * 100) / 100;
        apiPrice  = Math.round((pp + (apiMarkup || userMarkup)) * 100) / 100;
      }

      return {
        provider_plan_id: plan.provider_plan_id,
        user_price:       userPrice,
        api_user_price:   apiPrice,
        active
      };
    });

    const ok = await confirmAction(
      'Import All New Plans',
      `Import ${plans.length} plans from ${provider}?`
    );
    if (!ok) return;

    try {
      const data = await fetchJSON(`${API}/import-bulk`, {
        method: 'POST',
        body: JSON.stringify({ provider, plans })
      });

      modalHide(importBulkModal);
      showToast(
        `Imported: ${data.summary.imported}, Skipped: ${data.summary.skipped}, Failed: ${data.summary.failed}`
      );
      fetchLivePlans();
      await loadProviders();
    } catch (e) {
      showToast('Bulk import failed: ' + e.message, 'danger');
    }
  });


  // ═══════════════════════════════════════════════════════
  //  PLAN ACTIONS (UPDATE PRICE / DEACTIVATE)
  // ═══════════════════════════════════════════════════════
  async function updateProviderPrice(planId, newPrice) {
    const ok = await confirmAction(
      'Update Provider Price',
      `Update provider price to ${fmtMoney(newPrice)} for plan ID ${planId}?`
    );
    if (!ok) return;

    try {
      await fetchJSON(`${PLANS_API}/${planId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          provider_price:         Number(newPrice),
          confirm_provider_price: Number(newPrice)
        })
      });
      showToast('Provider price updated ✅');
      fetchLivePlans();
    } catch (e) {
      showToast('Update failed: ' + e.message, 'danger');
    }
  }

  async function deactivatePlan(planId) {
    const ok = await confirmAction(
      'Deactivate Plan',
      `Deactivate plan ${planId}? Provider has disabled this plan.`
    );
    if (!ok) return;

    try {
      await fetchJSON(`${PLANS_API}/${planId}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: false })
      });
      showToast('Plan deactivated ✅');
      fetchLivePlans();
    } catch (e) {
      showToast('Failed: ' + e.message, 'danger');
    }
  }


  // ═══════════════════════════════════════════════════════
  //  CROSS-PROVIDER COMPARISON
  // ═══════════════════════════════════════════════════════
  async function loadComparison() {
    const networkId = compareNetwork?.value || '';
    show(compareLoading);

    try {
      let url = `${API}/compare`;
      if (networkId) url += `/${networkId}`;

      const data = await fetchJSON(url);
      state.compareResults = data;
      renderComparison(data);
    } catch (e) {
      showToast('Compare failed: ' + e.message, 'danger');
    } finally {
      hide(compareLoading);
    }
  }

  function renderComparison(data) {
    if (!compareResults) return;

    const groups = data.multi_provider_groups || [];

    if (!groups.length) {
      compareResults.innerHTML = `
        <div style="text-align:center;padding:3rem;opacity:.5;">
          No plans found across multiple providers for comparison.
          <br>Import plans from different providers first.
        </div>`;
      return;
    }

    let html = `
      <div class="small muted" style="margin-bottom:10px;">
        ${groups.length} plan groups found across multiple providers.
        Groups with biggest price differences shown first.
      </div>`;

    groups.forEach(group => {
      html += `
        <div class="compare-group">
          <div class="cg-head">
            <div>
              <b>${escapeHTML(group.network_name || '')} ${escapeHTML(group.volume || '')} ${escapeHTML(group.data_type || '')}</b>
              <span class="small muted" style="margin-left:8px;">
                ${group.plans.length} providers
              </span>
            </div>
            <div class="row" style="gap:6px;">
              <span class="small">
                Save up to: <b class="price-diff ${group.price_range > 0 ? 'down' : 'same'}">
                  ${fmtMoney(group.price_range)}
                </b>
              </span>
              ${group.plans.length >= 2 ? `
                <button class="btn ghost js-quick-merge"
                        data-plans='${JSON.stringify(group.plans.map(p => ({ plan_id: String(p.id), provider: p.provider, price: p.provider_price })))}'
                        data-name="${escapeHTML(`${group.network_name} ${group.volume} ${group.data_type}`)}"
                        style="font-size:.72rem;">
                  🔗 Quick Merge
                </button>
              ` : ''}
            </div>
          </div>`;

      group.plans.forEach(plan => {
        const bc        = providerBadgeStyle(plan.provider);
        const isCheapest = Number(plan.provider_price) === group.min_provider_price;

        html += `
          <div class="compare-row">
            <span class="provider-pill"
                  style="background:${bc.bg};border:1px solid ${bc.border};color:${bc.color};">
              ${escapeHTML(plan.provider)}
            </span>
            <span>${fmtMoney(plan.provider_price)}</span>
            ${isCheapest && group.plans.length > 1
              ? '<span class="small" style="color:#10b981;">★ Cheapest</span>'
              : ''}
            <span class="small muted" style="margin-left:auto;">
              User: ${fmtMoney(plan.user_price)} •
              API: ${fmtMoney(plan.api_user_price)}
            </span>
            <span style="font-size:.7rem;padding:1px 6px;border-radius:999px;
              background:${plan.active ? 'rgba(16,185,129,.15)' : 'rgba(239,68,68,.15)'};
              border:1px solid ${plan.active ? 'rgba(16,185,129,.4)' : 'rgba(239,68,68,.4)'};
              color:${plan.active ? '#10b981' : '#ef4444'};">
              ${plan.active ? 'On' : 'Off'}
            </span>
          </div>`;
      });

      html += `</div>`;
    });

    compareResults.innerHTML = html;

    // Bind quick merge
    $$('.js-quick-merge', compareResults).forEach(btn => {
      btn.addEventListener('click', () => {
        const plans = JSON.parse(btn.dataset.plans);
        const name  = btn.dataset.name;
        quickMerge(plans, name);
      });
    });
  }

  async function quickMerge(plans, mergeName) {
    const ok = await confirmAction(
      'Quick Merge',
      `Create merge group "${mergeName}" with ${plans.length} providers?\n\nCheapest provider will be priority 1.`
    );
    if (!ok) return;

    // Sort by price (cheapest = priority 1)
    plans.sort((a, b) => (a.price || 0) - (b.price || 0));

    const plan_ids = plans.map((p, i) => ({
      plan_id:  p.plan_id,
      priority: i + 1
    }));

    try {
      await fetchJSON(`${PLANS_API}/merges`, {
        method: 'POST',
        body: JSON.stringify({
          merge_name: mergeName + ' (Merged)',
          plan_ids,
          active: true
        })
      });
      showToast('Merge group created ✅');
    } catch (e) {
      showToast('Merge failed: ' + e.message, 'danger');
    }
  }


  // ═══════════════════════════════════════════════════════
  //  NOTIFICATIONS
  // ═══════════════════════════════════════════════════════
  async function loadNotifCount() {
    try {
      const data = await fetchJSON(`${API}/notifications/count`);
      state.notifCount = data.count || 0;
      if (notifCount) {
        notifCount.textContent = state.notifCount;
        if (state.notifCount > 0) show(notifCount);
        else hide(notifCount);
      }
    } catch (_) {}
  }

  async function loadNotifications() {
    show(notifsLoading);
    try {
      const data = await fetchJSON(`${API}/notifications?limit=50`);
      state.notifications = data.data || [];
      renderNotifications();
    } catch (e) {
      showToast('Failed to load notifications', 'danger');
    } finally {
      hide(notifsLoading);
    }
  }

  function renderNotifications() {
    if (!notifsList) return;

    if (!state.notifications.length) {
      notifsList.innerHTML = `
        <div style="text-align:center;padding:2rem;opacity:.5;">
          No unread price change alerts 🎉
        </div>`;
      return;
    }

    notifsList.innerHTML = state.notifications.map(n => {
      const bc = providerBadgeStyle(n.provider);
      const changeDir = Number(n.change_amount) > 0 ? 'up' : 'down';
      const changeIcon = changeDir === 'up' ? '📈' : '📉';
      const typeLabel = {
        price_increase: 'Price Increased',
        price_decrease: 'Price Decreased',
        plan_disabled:  'Plan Disabled',
        plan_enabled:   'Plan Enabled',
        new_plan:       'New Plan Available'
      }[n.notification_type] || n.notification_type;

      return `
        <div class="card" style="padding:10px 14px;margin-bottom:8px;
                                  border-left:3px solid ${changeDir === 'up' ? '#ef4444' : '#10b981'};">
          <div class="row" style="justify-content:space-between;margin-bottom:4px;">
            <div>
              <span style="background:${bc.bg};border:1px solid ${bc.border};
                           color:${bc.color};padding:1px 6px;border-radius:999px;
                           font-size:.7rem;font-weight:700;">
                ${escapeHTML(n.provider)}
              </span>
              <span class="small" style="margin-left:6px;">${changeIcon} ${typeLabel}</span>
            </div>
            <span class="small muted">${relTime(n.created_at)}</span>
          </div>
          <div>
            <b>${escapeHTML(n.plan_name || '')}</b>
            <span class="small muted">
              ${escapeHTML(n.network_name || '')} • ${escapeHTML(n.volume || '')}
            </span>
          </div>
          <div class="small" style="margin-top:4px;">
            ${fmtMoney(n.old_price)} → ${fmtMoney(n.new_price)}
            <span class="price-diff ${changeDir}">
              (${changeDir === 'up' ? '+' : ''}${fmtMoney(n.change_amount)})
            </span>
          </div>
          <div class="row" style="gap:4px;margin-top:6px;">
            <button class="btn ghost js-notif-read" data-id="${n.id}"
                    style="font-size:.72rem;">✓ Read</button>
            <button class="btn ghost js-notif-dismiss" data-id="${n.id}"
                    style="font-size:.72rem;color:#ef4444;">✕ Dismiss</button>
          </div>
        </div>`;
    }).join('');

    $$('.js-notif-read', notifsList).forEach(btn =>
      btn.addEventListener('click', async () => {
        await fetchJSON(`${API}/notifications/read`, {
          method: 'POST',
          body: JSON.stringify({ ids: [Number(btn.dataset.id)] })
        });
        loadNotifications();
        loadNotifCount();
      }));

    $$('.js-notif-dismiss', notifsList).forEach(btn =>
      btn.addEventListener('click', async () => {
        await fetchJSON(`${API}/notifications/dismiss`, {
          method: 'POST',
          body: JSON.stringify({ ids: [Number(btn.dataset.id)] })
        });
        loadNotifications();
        loadNotifCount();
      }));
  }

  // Notification bell click
  notifBell?.addEventListener('click', async () => {
    if (state.notifCount === 0) {
      showToast('No new notifications', 'info');
      return;
    }

    try {
      const data = await fetchJSON(`${API}/notifications?limit=20`);
      if (notifModalList) {
        notifModalList.innerHTML = (data.data || []).map(n => {
          const changeDir = Number(n.change_amount) > 0 ? 'up' : 'down';
          return `
            <div style="padding:8px 0;border-bottom:1px solid var(--border);">
              <div>
                <b>${escapeHTML(n.plan_name || '')}</b>
                <span class="small muted">(${escapeHTML(n.provider)})</span>
              </div>
              <div class="small">
                ${fmtMoney(n.old_price)} → ${fmtMoney(n.new_price)}
                <span class="price-diff ${changeDir}">
                  (${changeDir === 'up' ? '+' : ''}${fmtMoney(n.change_amount)})
                </span>
              </div>
            </div>`;
        }).join('');
      }
      modalShow(notifModal);
    } catch (e) {
      showToast('Failed to load notifications', 'danger');
    }
  });

  notifMarkAllBtn?.addEventListener('click', async () => {
    await fetchJSON(`${API}/notifications/read`, {
      method: 'POST', body: '{}'
    });
    modalHide(notifModal);
    loadNotifCount();
    showToast('All notifications marked as read ✅');
  });

  markAllReadBtn?.addEventListener('click', async () => {
    await fetchJSON(`${API}/notifications/read`, {
      method: 'POST', body: '{}'
    });
    loadNotifications();
    loadNotifCount();
    showToast('All marked as read ✅');
  });

  dismissAllBtn?.addEventListener('click', async () => {
    const ok = await confirmAction('Dismiss All', 'Dismiss all notifications?');
    if (!ok) return;
    await fetchJSON(`${API}/notifications/dismiss`, {
      method: 'POST', body: '{}'
    });
    loadNotifications();
    loadNotifCount();
    showToast('All dismissed ✅');
  });

  refreshNotifsBtn?.addEventListener('click', () => loadNotifications());


  // ═══════════════════════════════════════════════════════
  //  SYNC LOG
  // ═══════════════════════════════════════════════════════
  async function loadSyncLog() {
    show(logLoading);
    try {
      const params = new URLSearchParams({
        limit:  20,
        offset: state.logOffset
      });
      if (state.logProvider) params.append('provider', state.logProvider);

      const data = await fetchJSON(`${API}/sync-log?${params}`);
      state.log      = data.data  || [];
      state.logTotal = data.total || 0;

      renderSyncLog();
    } catch (e) {
      showToast('Failed to load sync log', 'danger');
    } finally {
      hide(logLoading);
    }
  }

  function renderSyncLog() {
    if (!logTable) return;

    if (!state.log.length) {
      logTable.innerHTML = `
        <div style="text-align:center;padding:2rem;opacity:.5;">
          No sync history yet. Run a sync to see results here.
        </div>`;
      if (logStats) logStats.textContent = '0 entries';
      return;
    }

    let html = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Provider</th>
              <th>Network</th>
              <th>Checked</th>
              <th>Matched</th>
              <th>Changed</th>
              <th>New</th>
              <th>Trigger</th>
              <th>Duration</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>`;

    state.log.forEach(entry => {
      const bc = providerBadgeStyle(entry.provider);
      html += `
        <tr class="sync-log-row ${entry.success ? 'success' : 'failed'}">
          <td class="small" title="${escapeHTML(entry.created_at)}">${relTime(entry.created_at)}</td>
          <td>
            <span style="background:${bc.bg};border:1px solid ${bc.border};
                         color:${bc.color};padding:1px 6px;border-radius:999px;
                         font-size:.7rem;font-weight:700;">
              ${escapeHTML(entry.provider)}
            </span>
          </td>
          <td class="small">${escapeHTML(entry.network_name || 'ALL')}</td>
          <td class="small">${entry.plans_checked || 0}</td>
          <td class="small" style="color:#10b981;">${entry.plans_matched || 0}</td>
          <td class="small" style="color:#f97316;">${entry.plans_changed || 0}</td>
          <td class="small" style="color:#3b82f6;">${entry.plans_new || 0}</td>
          <td class="small">${entry.trigger_type || '—'}</td>
          <td class="small">${entry.duration_ms ? `${(entry.duration_ms / 1000).toFixed(1)}s` : '—'}</td>
          <td>
            ${entry.success
              ? '<span style="color:#10b981;font-size:.8rem;">✅</span>'
              : `<span style="color:#ef4444;font-size:.8rem;" title="${escapeHTML(entry.error_message || '')}">❌</span>`
            }
          </td>
        </tr>`;
    });

    html += `</tbody></table></div>`;
    logTable.innerHTML = html;

    if (logStats) {
      logStats.textContent = `${state.logOffset + 1}–${state.logOffset + state.log.length} of ${state.logTotal}`;
    }
    if (logPrev) logPrev.disabled = state.logOffset <= 0;
    if (logNext) logNext.disabled = state.logOffset + 20 >= state.logTotal;
  }

  logPrev?.addEventListener('click', () => {
    state.logOffset = Math.max(0, state.logOffset - 20);
    loadSyncLog();
  });

  logNext?.addEventListener('click', () => {
    state.logOffset += 20;
    loadSyncLog();
  });

  logProviderFilter?.addEventListener('change', () => {
    state.logProvider = logProviderFilter.value;
    state.logOffset   = 0;
    loadSyncLog();
  });

  refreshLogBtn?.addEventListener('click', () => loadSyncLog());


  // ═══════════════════════════════════════════════════════
  //  EVENT LISTENERS
  // ═══════════════════════════════════════════════════════
  fetchPlansBtn?.addEventListener('click', fetchLivePlans);
  syncAllBtn?.addEventListener('click', syncAll);
  pingAllBtn?.addEventListener('click', pingAll);
  compareBtn?.addEventListener('click', loadComparison);

  // Modal close buttons
  $$('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-close');
      const el = $(target);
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
    await loadProviders();
    await loadNotifCount();
  })();

  // Auto-refresh notification count every 2 minutes
  setInterval(loadNotifCount, 120000);

})();
