// admin/assets/js/pages/pending-transactions.js
(() => {
  console.log('pending-transactions.js loaded');

  const qs = (s, el = document) => el.querySelector(s);
  const qsa = (s, el = document) => Array.from(el.querySelectorAll(s));

  const tbody = qs('#tbody');
  const searchInput = qs('#searchInput');
  const providerSelect = qs('#providerSelect');
  const typeSelect = qs('#typeSelect');
  const pageSizeSelect = qs('#pageSizeSelect');
  const autoRefreshChk = qs('#autoRefreshChk');
  const refreshBtn = qs('#refreshBtn');
  const prevBtn = qs('#prevBtn');
  const nextBtn = qs('#nextBtn');
  const pageInfo = qs('#pageInfo');
  const summaryText = qs('#summaryText');

  const modal = qs('#modal');
  const modalTitle = qs('#modalTitle');
  const modalBody = qs('#modalBody');
  const modalClose = qs('#modalClose');
  const modalCancel = qs('#modalCancel');
  const modalConfirm = qs('#modalConfirm');
  const toastEl = qs('#toast');

  // Keep selected action/row in scope for confirm handler
  let modalCurrentAction = null;
  let modalCurrentRow = null;

  const state = {
    q: '',
    provider: '',
    type: '',
    sort: 'created_at:desc',
    page: 1,
    pageSize: 20,
    total: 0,
    auto: false,
    poller: null,
    lastData: []
  };

  // Helpers
  const fmtMoney = (n) => {
    const v = Number(n ?? 0);
    if (!Number.isFinite(v)) return '0.00';
    return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  const fmtDate = (iso) => {
    try { return new Date(iso).toLocaleString(); } catch { return iso || ''; }
  };
  const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const showToast = (msg, ms = 3500) => {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    toastEl.style.opacity = '1';
    setTimeout(() => {
      toastEl.style.opacity = '0';
      setTimeout(() => (toastEl.style.display = 'none'), 300);
    }, ms);
  };
  const setLoading = (yes) => {
    if (yes) {
      tbody.innerHTML = `
        <tr class="skeleton"><td colspan="9" style="height:42px;"></td></tr>
        <tr class="skeleton"><td colspan="9" style="height:42px;"></td></tr>
        <tr class="skeleton"><td colspan="9" style="height:42px;"></td></tr>
        <tr class="skeleton"><td colspan="9" style="height:42px;"></td></tr>
        <tr class="skeleton"><td colspan="9" style="height:42px;"></td></tr>
      `;
      summaryText.textContent = 'Loading…';
    }
  };
  const pushURL = () => {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.provider) params.set('provider', state.provider);
    if (state.type) params.set('type', state.type);
    if (state.page && state.page !== 1) params.set('page', String(state.page));
    if (state.pageSize && state.pageSize !== 20) params.set('pageSize', String(state.pageSize));
    params.set('sort', state.sort);
    history.replaceState(null, '', `${location.pathname}?${params.toString()}`);
  };
  const readURL = () => {
    const p = new URLSearchParams(location.search);
    state.q = p.get('q') || '';
    state.provider = p.get('provider') || '';
    state.type = p.get('type') || '';
    state.page = parseInt(p.get('page') || '1', 10);
    state.pageSize = parseInt(p.get('pageSize') || '20', 10);
    state.sort = p.get('sort') || 'created_at:desc';

    searchInput.value = state.q;
    providerSelect.value = state.provider;
    typeSelect.value = state.type;
    pageSizeSelect.value = String(state.pageSize);
  };

  async function fetchPending() {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      params.set('page', String(state.page));
      params.set('pageSize', String(state.pageSize));
      params.set('sort', state.sort);
      if (state.q) params.set('q', state.q);
      if (state.provider) params.set('provider', state.provider);
      if (state.type) params.set('type', state.type);

      const res = await fetch(`/api/admin/transactions/pending?${params.toString()}`, {
        credentials: 'same-origin'
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.msg || 'Failed');

      state.total = json.total || 0;
      state.lastData = json.data || [];

      buildFilterOptionsFromData(state.lastData);
      renderRows(state.lastData);

      const from = state.total === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
      const to = Math.min(state.page * state.pageSize, state.total);
      pageInfo.textContent = `Showing ${from}–${to} of ${state.total}`;
      summaryText.textContent = `Pending count: ${state.total}`;
    } catch (e) {
      console.error(e);
      tbody.innerHTML = `<tr><td colspan="9" class="muted">Error loading pending transactions.</td></tr>`;
      summaryText.textContent = 'Error';
      showToast('Error loading list');
    }
  }

  function buildFilterOptionsFromData(rows) {
    // Provider
    const providerOpts = new Set(qsa('option', providerSelect).map(o => o.value));
    if (providerOpts.size <= 1) {
      const providers = [...new Set(rows.map(r => r.provider).filter(Boolean))].sort();
      providerSelect.innerHTML = `<option value="">All Providers</option>` +
        providers.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
      providerSelect.value = state.provider;
    }
    // Type
    const typeOpts = new Set(qsa('option', typeSelect).map(o => o.value));
    if (typeOpts.size <= 1) {
      const types = [...new Set(rows.map(r => r.type).filter(Boolean))].sort();
      typeSelect.innerHTML = `<option value="">All Types</option>` +
        types.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
      typeSelect.value = state.type;
    }
  }

  function renderRows(rows) {
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="9" class="muted">No pending transactions.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(r => {
      const amount = r.amount_charged ?? r.amount ?? 0;
      const name = (r.full_name || '').trim();
      const email = (r.email || '').trim();
      const userLine = `${escapeHtml(r.uid)}${name ? ' • ' + escapeHtml(name) : ''}${email ? ' • ' + escapeHtml(email) : ''}`;
      const statusBadge = `<span class="badge warn">${escapeHtml(r.status || 'PENDING')}</span>`;
      const created = fmtDate(r.created_at);

      return `
        <tr data-id="${r.id}">
          <td>${created}</td>
          <td>
            <div><b>${escapeHtml(r.request_id)}</b></div>
            <div class="small muted">${escapeHtml(r.product || '')} ${r.service_id ? ' • ' + escapeHtml(r.service_id) : ''}</div>
          </td>
          <td>${userLine}</td>
          <td>${escapeHtml(r.type || '')}</td>
          <td>${escapeHtml(r.provider || '')}</td>
          <td>${escapeHtml(r.phone || '')}</td>
          <td>₦${fmtMoney(amount)}</td>
          <td>${statusBadge}</td>
          <td>
            <div class="row">
              <button type="button" class="btn ghost act-success" data-action="success" title="Mark as Success">Success</button>
              <button type="button" class="btn ghost act-fail" data-action="fail" title="Mark as Failed">Fail</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // Global click handler with capture (robust)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const tr = btn.closest('tr[data-id]');
    if (!tr) return;

    const id = tr.dataset.id;
    const row = state.lastData.find(x => String(x.id) === String(id));
    if (!row) return;

    const action = btn.dataset.action;
    if (action === 'success') openModal('success', row);
    if (action === 'fail') openModal('fail', row);
  }, true);

  function openModal(action, row) {
    modalCurrentAction = action;
    modalCurrentRow = row;

    modalTitle.innerHTML = `<b>Confirm ${action.toUpperCase()}</b>`;
    const amount = row.amount_charged ?? row.amount ?? 0;

    // Estimate refund (only if debited: balance_after < balance_before)
    const bBefore = toNum(row.balance_before);
    const bAfter = toNum(row.balance_after);
    const diff = (bBefore != null && bAfter != null) ? (bBefore - bAfter) : null;
    const wasDebited = (bBefore != null && bAfter != null && bAfter < bBefore);
    const estRefund = wasDebited
      ? (diff > 0 ? diff : (toNum(row.amount_charged) ?? toNum(row.amount) ?? 0))
      : 0;

    const reasonLabel = action === 'fail' ? 'Reason (why failed):' : 'Note (optional):';
    const refundLine = action === 'fail'
      ? `<div class="small ${wasDebited ? '' : 'muted'}" style="margin-top:6px;">
            ${wasDebited ? `Estimated refund: ₦${fmtMoney(estRefund)}` : `No refund will be issued (user not debited)`}
         </div>`
      : '';

    modalBody.innerHTML = `
      <div style="line-height:1.5">
        <div><b>Request ID:</b> ${escapeHtml(row.request_id)}</div>
        <div><b>User:</b> ${escapeHtml(row.uid)} ${row.full_name ? '• ' + escapeHtml(row.full_name) : ''} ${row.email ? '• ' + escapeHtml(row.email) : ''}</div>
        <div><b>Provider:</b> ${escapeHtml(row.provider || '')}</div>
        <div><b>Product:</b> ${escapeHtml(row.product || '')}</div>
        <div><b>Amount:</b> ₦${fmtMoney(amount)}</div>
        ${refundLine}
      </div>
      <div style="margin-top:10px;">
        <label class="small muted">${reasonLabel}</label>
        <textarea id="reasonInput" class="input" rows="3" style="width:100%;"></textarea>
      </div>
    `;

    modal.classList.add('show');
  }

  function closeModal() {
    modal.classList.remove('show');
    modalCurrentAction = null;
    modalCurrentRow = null;
  }

  modalClose.addEventListener('click', closeModal);
  modalCancel.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  // Confirm handler with better error surfacing
  modalConfirm.onclick = async () => {
    if (!modalCurrentRow || !modalCurrentAction) return;
    try {
      modalConfirm.disabled = true;
      const reason = (qs('#reasonInput')?.value || '').trim();
      const res = await fetch(`/api/admin/transactions/id/${modalCurrentRow.id}/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: modalCurrentAction, reason })
      });

      const text = await res.text();
      let json; try { json = JSON.parse(text); } catch (_) {}
      if (!res.ok || !json?.success) {
        const msg = json?.msg || text || 'Action failed';
        throw new Error(msg);
      }

      closeModal();

      // Remove row immediately
      const idx = state.lastData.findIndex(x => x.id === modalCurrentRow.id);
      if (idx >= 0) state.lastData.splice(idx, 1);
      const trGone = tbody.querySelector(`tr[data-id="${modalCurrentRow.id}"]`);
      if (trGone) trGone.remove();

      if (modalCurrentAction === 'fail') {
        const refundInfo = json.refunded ? ` • Refunded ₦${fmtMoney(json.refund_amount)}` : ' • No refund (not debited)';
        showToast(`Marked FAILED${refundInfo}`);
      } else {
        showToast('Marked SUCCESS');
      }

      await fetchPending();
    } catch (err) {
      console.error(err);
      showToast(err.message || 'Action failed');
    } finally {
      modalConfirm.disabled = false;
    }
  };

  // Controls
  refreshBtn.addEventListener('click', () => {
    state.page = 1;
    pushURL();
    fetchPending();
  });
  prevBtn.addEventListener('click', () => {
    if (state.page > 1) {
      state.page--;
      pushURL();
      fetchPending();
    }
  });
  nextBtn.addEventListener('click', () => {
    const maxPage = Math.ceil(state.total / state.pageSize) || 1;
    if (state.page < maxPage) {
      state.page++;
      pushURL();
      fetchPending();
    }
  });
  pageSizeSelect.addEventListener('change', () => {
    state.pageSize = parseInt(pageSizeSelect.value, 10) || 20;
    state.page = 1;
    pushURL();
    fetchPending();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      state.q = searchInput.value.trim();
      state.page = 1;
      pushURL();
      fetchPending();
    }
  });
  providerSelect.addEventListener('change', () => {
    state.provider = providerSelect.value;
    state.page = 1;
    pushURL();
    fetchPending();
  });
  typeSelect.addEventListener('change', () => {
    state.type = typeSelect.value;
    state.page = 1;
    pushURL();
    fetchPending();
  });
  autoRefreshChk.addEventListener('change', () => {
    state.auto = autoRefreshChk.checked;
    setupPolling();
  });

  function setupPolling() {
    if (state.poller) {
      clearInterval(state.poller);
      state.poller = null;
    }
    if (state.auto) {
      state.poller = setInterval(fetchPending, 20000); // 20s
    }
  }

  // Init
  readURL();
  fetchPending().then(() => {
    autoRefreshChk.checked = state.auto;
    setupPolling();
  });

})();
