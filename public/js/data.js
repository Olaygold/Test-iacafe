
// /js/data.js
document.addEventListener('DOMContentLoaded', () => {
  // Greeting
  (function greet() {
    const h = new Date().getHours();
    const el = document.getElementById('greetingText');
    if (el) el.textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + '!';
  })();

  // Elements
  const netGrid    = document.getElementById('netGrid');
  const searchInput= document.getElementById('searchInput');
  const plansGrid  = document.getElementById('plansGrid');
  const recentBox  = document.getElementById('recentTx');

  // Modals
  const detailsModal    = document.getElementById('planDetailsModal');
  const confirmModal    = document.getElementById('dataConfirmModal');
  const pinModal        = document.getElementById('dataPinModal');
  const processingModal = document.getElementById('processingModal');

  // Details modal fields
  const planTitle = document.getElementById('planTitle');
  const planBody  = document.getElementById('planBody');
  const closePlanBtn = document.getElementById('closePlanBtn');

  // Confirm fields
  const confirmDetails   = document.getElementById('confirmDetails');
  const buyPhone         = document.getElementById('buyPhone');
  const buyError         = document.getElementById('buyError');
  const proceedPinBtn    = document.getElementById('proceedPinBtn');
  const cancelConfirmBtn = document.getElementById('cancelConfirmBtn');

  // PIN fields
  const buyPin        = document.getElementById('buyPin');
  const pinErr        = document.getElementById('pinErr');
  const confirmBuyBtn = document.getElementById('confirmBuyBtn');
  const cancelPinBtn  = document.getElementById('cancelPinBtn');

  // Toast
  const statusToast = document.getElementById('statusToast');

  // State
  let selectedNetwork = null;
  let plans = [];
  let selectedPlan = null;

  // Helpers
  const money = n => '₦' + Number(n || 0).toLocaleString();
  function openModal(node) { node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node) { node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }
  function toast(text){
    CafeUI.notify(text ?? '', 'info');
  }
  function escapeHtml(s = '') {
    return String(s).replace(/[&<>"']/g, (m) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  }
  function normalizePhone(raw) {
    let digits = String(raw || '').replace(/\D+/g, '');
    if (digits.startsWith('234')) digits = '0' + digits.slice(3);
    if (digits.startsWith('+234')) digits = '0' + digits.slice(4);
    if (digits.length === 10) digits = '0' + digits;
    return digits;
  }

  // Header + recent
  async function loadDashboard() {
    try {
      const r = await fetch('/api/dashboard', { credentials: 'include' });
      const d = await r.json();
      if (!d.success) throw new Error();

      // Header
      document.getElementById('userNameHeader').textContent = d.user.full_name;
      document.getElementById('walletHeader').textContent = money(d.user.balance);
      const nameD = document.getElementById('userNameDrawer'); if (nameD) nameD.textContent = d.user.full_name;
      const emailD = document.getElementById('userEmailDrawer'); if (emailD) emailD.textContent = d.user.email;
      const uidD = document.getElementById('userUIDDrawer'); if (uidD) uidD.textContent = d.user.uid;
      const walD = document.getElementById('walletBalanceDrawer'); if (walD) walD.textContent = money(d.user.balance);

      // Recent tx
      recentBox.innerHTML = '';
      const txs = d.transactions || [];
      if (!txs.length) {
        recentBox.innerHTML = '<div class="text-center py-3 text-muted">No recent transactions</div>';
      } else {
        txs.forEach(tx => {
          const statusClass =
            tx.status === 'success' ? 'status-success' :
            tx.status === 'pending' ? 'status-pending' :
            tx.status === 'refunded' ? 'status-refunded' : 'status-failed';
          const el = document.createElement('div');
          el.className = 'tx-item mb-2';
          el.innerHTML = `
            <div class="d-flex justify-content-between align-items-start">
              <div>
                <div class="fw-semibold">${escapeHtml(tx.type || 'data')}</div>
                <div class="small opacity-75">${tx.created_at ? new Date(tx.created_at).toLocaleString() : ''}</div>
              </div>
              <div class="text-end">
                <div class="fw-bold">${money(tx.amount)}</div>
                <span class="status-pill ${statusClass}">${escapeHtml(tx.status || '')}</span>
              </div>
            </div>
          `;
          recentBox.appendChild(el);
        });
      }
    } catch {
      document.getElementById('userNameHeader').textContent = 'Guest';
      document.getElementById('walletHeader').textContent = money(0);
      recentBox.innerHTML = '<div class="text-danger p-3">Failed to load transactions</div>';
    }
  }

  // Plans
  async function loadPlansForNetwork(serviceId) {
    plansGrid.innerHTML = '';
    for (let i=0;i<8;i++){ const sk=document.createElement('div'); sk.className='skeleton'; plansGrid.appendChild(sk); }

    try {
      const res = await fetch('/api/data/plans?service_id=' + encodeURIComponent(serviceId), { credentials: 'include', cache: 'no-store' });
      const j = await res.json();
      const raw = j?.plans || (Array.isArray(j) ? j : []);
      plans = raw.map(p => ({
        id: p.id,
        service_id: p.service_id || serviceId,
        variation_id: p.variation_id || p.variation || p.id,
        name: p.name || p.data_plan || '',
        price: Number(p.price || 0),
        availability: p.availability ?? 'Available'
      }));
      applySearchFilter();
    } catch (err) {
      console.error('plans error', err);
      plansGrid.innerHTML = '<div class="center-note">Failed loading plans</div>';
    }
  }

  function renderPlans(list) {
    if (!selectedNetwork) {
      plansGrid.innerHTML = '<div class="center-note">Pick a network above to load plans.</div>';
      return;
    }
    if (!list || !list.length) {
      plansGrid.innerHTML = '<div class="center-note">No plans for this network.</div>';
      return;
    }
    plansGrid.innerHTML = '';
    list.forEach(p => {
      const el = document.createElement('div');
      el.className = 'data-card';
      el.innerHTML = `
        <div class="d-flex justify-content-between align-items-start mb-2">
          <div><span class="network-tag">${escapeHtml((p.service_id || '').toUpperCase())}</span></div>
          <div class="text-end"><div class="plan-price">${money(p.price)}</div></div>
        </div>
        <div class="plan-name text-truncate">${escapeHtml(p.name || 'Plan')}</div>
        <div class="plan-meta">${escapeHtml(p.availability || '')} • VID: ${escapeHtml(p.variation_id || '')}</div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-sm btn-ghost w-50" data-action="details">Details</button>
          <button class="btn btn-sm btn-brand w-50" data-action="buy">Buy</button>
        </div>
      `;
      el.querySelector('[data-action="details"]').addEventListener('click', () => {
        openPlanDetails(p, selectedNetwork);
      });
      el.querySelector('[data-action="buy"]').addEventListener('click', () => openConfirm(p));
      plansGrid.appendChild(el);
    });
  }

  function applySearchFilter() {
    const q = searchInput.value.trim().toLowerCase();
    const filtered = plans.filter(p =>
      !q || (p.name || '').toLowerCase().includes(q) || (p.variation_id || '').toLowerCase().includes(q)
    );
    renderPlans(filtered);
  }

  // Plan details (modal instead of alert)
  function openPlanDetails(p, currentNet = '') {
    planTitle.textContent = p.name || 'Plan Details';
    planBody.innerHTML = `
      <div class="row g-2">
        <div class="col-6"><small class="small-muted">Network</small><div class="fw-bold">${escapeHtml(currentNet || p.service_id || '—')}</div></div>
        <div class="col-6"><small class="small-muted">Price</small><div class="fw-bold text-accent">${money(p.price)}</div></div>
        <div class="col-6"><small class="small-muted">Availability</small><div class="fw-bold">${escapeHtml(p.availability || '—')}</div></div>
        <div class="col-6"><small class="small-muted">Variation ID</small><div class="fw-bold">${escapeHtml(p.variation_id || '—')}</div></div>
      </div>
    `;
    openModal(detailsModal);
  }

  closePlanBtn.addEventListener('click', ()=> closeModal(detailsModal));

  // Confirm + PIN flow with animations
  function openConfirm(plan) {
    selectedPlan = plan;
    confirmDetails.textContent = `${(plan.service_id || '').toUpperCase()} — ${plan.name} — ${money(plan.price)}`;
    buyPhone.value = '';
    buyError.classList.add('hidden');
    openModal(confirmModal);
  }

  cancelConfirmBtn.addEventListener('click', () => closeModal(confirmModal));
  proceedPinBtn.addEventListener('click', () => {
    const phoneRaw = buyPhone.value.trim();
    const normalized = normalizePhone(phoneRaw);
    if (!/^\d{11,15}$/.test(normalized)) {
      buyError.textContent = 'Enter a valid phone number';
      buyError.classList.remove('hidden');
      return;
    }
    buyError.classList.add('hidden');
    closeModal(confirmModal);
    pinErr.classList.add('hidden');
    buyPin.value = '';
    openModal(pinModal);
    buyPin.focus();
  });

  cancelPinBtn.addEventListener('click', () => closeModal(pinModal));

  confirmBuyBtn.addEventListener('click', async () => {
    if (!selectedPlan) return;
    const phone = normalizePhone(buyPhone.value.trim());
    const pin = (buyPin.value || '').trim();

    if (!/^\d{11,15}$/.test(phone)) {
      pinErr.textContent = 'Invalid phone';
      pinErr.classList.remove('hidden');
      return;
    }
    if (!/^\d{4}$/.test(pin)) {
      pinErr.textContent = 'Enter a valid 4‑digit PIN';
      pinErr.classList.remove('hidden');
      return;
    }
    pinErr.classList.add('hidden');

    closeModal(pinModal);
    openModal(processingModal);
    try {
      const payload = {
        phone,
        service_id: selectedPlan.service_id,
        variation_id: selectedPlan.variation_id,
        pin
      };
      const res = await fetch('/api/data/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      const j = await res.json();
      closeModal(processingModal);

      if (!res.ok || !j.success) {
        toast(j.msg || 'Purchase failed');
        return;
      }
      toast(j.msg || 'Order processing');
      await loadDashboard();
      if (selectedNetwork) await loadPlansForNetwork(selectedNetwork);
    } catch (e) {
      closeModal(processingModal);
      toast('Server error. Try again.');
    }
  });

  // Network select
  netGrid.querySelectorAll('.net-card').forEach(card => {
    card.addEventListener('click', async () => {
      netGrid.querySelectorAll('.net-card').forEach(n => n.classList.remove('active'));
      card.classList.add('active');
      selectedNetwork = card.getAttribute('data-net');
      await loadPlansForNetwork(selectedNetwork);
    });
  });

  // Search
  searchInput.addEventListener('input', () => { if (selectedNetwork) applySearchFilter(); });

  // Copy UID icon in drawer
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = document.getElementById('userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try {
        await navigator.clipboard.writeText(uid);
        toast('UID copied');
      } catch {}
    }
  });

  // Close overlays on backdrop click
  [detailsModal, confirmModal, pinModal, processingModal].forEach(mod => {
    mod.addEventListener('click', e => { if (e.target === mod) closeModal(mod); });
  });

  // Init
  if (window.App?.loadHeader) window.App.loadHeader();
  loadDashboard();

  // Optional auto refresh plans every 12min if a network is selected
  setInterval(() => { if (selectedNetwork) loadPlansForNetwork(selectedNetwork); }, 12 * 60 * 1000);
});
