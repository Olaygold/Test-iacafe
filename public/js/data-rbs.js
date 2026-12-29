
// /js/data-247.js
document.addEventListener('DOMContentLoaded', async () => {
  // Helpers
  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const money = n => '₦' + Number(n || 0).toLocaleString();
  const toast = (m, t = 'info', ms = 2400) => Common?.toast ? Common.toast(m, t, ms) : (() => {
    const el = $('#toast'); if (!el) return; el.textContent = m;
    el.classList.remove('hidden'); el.classList.add('animate-pop');
    setTimeout(()=>el.classList.remove('animate-pop'),200);
    setTimeout(()=>el.classList.add('hidden'),ms);
  })();

  function openModal(node){ node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node){ node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }

  function normalizePhone(raw){
    let d = String(raw || '').replace(/\D+/g, '');
    if (d.startsWith('234')) d = '0' + d.slice(3);
    if (d.startsWith('+234')) d = '0' + d.slice(4);
    if (d.length === 10) d = '0' + d;
    return d;
  }

  // Offcanvas include (fallback if Common.loadOffcanvas not used)
  const oc = $('#offcanvas-container');
  if (oc?.dataset.include) {
    try { const h = await fetch(oc.dataset.include, { cache: 'no-cache' }); oc.innerHTML = await h.text(); } catch {}
  }

  // Shared header
  Common?.greet && Common.greet();
  Common?.loadDashboardPieces && Common.loadDashboardPieces();

  // Elements
  const netGrid = $('#netGrid');
  const searchInput = $('#searchInput');
  const plansGrid = $('#plansGrid');
  const plansStatus = $('#plansStatus');

  const planDetailsModal = $('#planDetailsModal');
  const planTitle = $('#planTitle');
  const planBody = $('#planBody');
  $('#closePlanBtn').addEventListener('click', ()=> closeModal(planDetailsModal));
  planDetailsModal.addEventListener('click', (e)=> { if (e.target === planDetailsModal) closeModal(planDetailsModal) });

  const confirmModal = $('#dataConfirmModal');
  const confirmDetails = $('#confirmDetails');
  const buyPhone = $('#buyPhone');
  const buyError = $('#buyError');
  $('#cancelConfirmBtn').addEventListener('click', ()=> closeModal(confirmModal));
  confirmModal.addEventListener('click', (e)=> { if (e.target === confirmModal) closeModal(confirmModal) });

  const pinModal = $('#dataPinModal');
  const pinInput = $('#buyPin');
  const pinErr = $('#pinErr');
  $('#cancelPinBtn').addEventListener('click', ()=> closeModal(pinModal));
  pinModal.addEventListener('click', (e)=> { if (e.target === pinModal) closeModal(pinModal) });

  const processingModal = $('#processingModal');

  const recentTxBox = $('#recentTx');

  // State
  let currentNetworkId = 1; // default MTN
  let currentNetworkName = 'MTN';
  let plans = [];
  let selectedPlan = null;

  // UI helpers
  function setSkeleton(n=8){
    plansGrid.innerHTML = '';
    for (let i=0;i<n;i++){
      const sk = document.createElement('div');
      sk.className = 'skeleton';
      plansGrid.appendChild(sk);
    }
  }

  async function loadPlans(networkId){
    selectedPlan = null;
    setSkeleton(8);
    plansStatus.textContent = 'Loading plans...';
    try{
      const r = await fetch(`/api/rbs/plans?network_id=${encodeURIComponent(networkId)}`, { credentials:'include' });
      const j = await r.json();
      if (!r.ok || !j.success) throw new Error(j.msg || 'Failed to load');
      plans = j.data || [];
      plansStatus.textContent = `${plans.length} plan(s)`;
      renderPlans();
    }catch(e){
      plansGrid.innerHTML = '<div class="center-note">Failed to load plans.</div>';
      plansStatus.textContent = 'Error';
    }
  }

  function renderPlans(){
    const q = (searchInput.value || '').trim().toLowerCase();
    const list = plans.filter(p =>
      !q ||
      String(p.name || '').toLowerCase().includes(q) ||
      String(p.data_type || '').toLowerCase().includes(q) ||
      String(p.validity || '').toLowerCase().includes(q) ||
      String(p.data_plan || '').toLowerCase().includes(q)
    );

    if (!list.length){
      plansGrid.innerHTML = '<div class="center-note">No plans match your filter.</div>';
      return;
    }

    plansGrid.innerHTML = '';
    list.forEach(p => {
      const el = document.createElement('div');
      el.className = 'data-card';
      el.innerHTML = `
        <div class="d-flex justify-content-between align-items-start mb-2">
          <span class="network-tag">${currentNetworkName}</span>
          <div class="plan-price">${money(p.user_price)}</div>
        </div>
        <div class="plan-name">${escapeHtml(p.name || 'Plan')}</div>
        <div class="plan-meta">${escapeHtml(p.validity || '')}${p.data_type ? ' • '+escapeHtml(p.data_type) : ''} • ID: ${escapeHtml(p.data_plan || '')}</div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-sm btn-ghost w-50" data-act="details">Details</button>
          <button class="btn btn-sm btn-brand w-50" data-act="buy">Buy</button>
        </div>
      `;
      el.querySelector('[data-act="details"]').addEventListener('click', () => {
        openPlanDetails(p);
      });
      el.querySelector('[data-act="buy"]').addEventListener('click', () => {
        selectedPlan = { data_plan: p.data_plan, name: p.name, price: Number(p.user_price) };
        openConfirm();
      });
      plansGrid.appendChild(el);
    });
  }

  function openPlanDetails(p){
    planTitle.textContent = p.name || 'Plan Details';
    planBody.innerHTML = `
      <div class="row g-2">
        <div class="col-6"><small class="small-muted">Network</small><div class="fw-bold">${escapeHtml(p.network_name || currentNetworkName)}</div></div>
        <div class="col-6"><small class="small-muted">Price</small><div class="fw-bold text-accent">${money(p.user_price)}</div></div>
        <div class="col-6"><small class="small-muted">Validity</small><div class="fw-bold">${escapeHtml(p.validity || '—')}</div></div>
        <div class="col-6"><small class="small-muted">Type</small><div class="fw-bold">${escapeHtml(p.data_type || '—')}</div></div>
        <div class="col-12"><small class="small-muted">Plan ID</small><div class="fw-bold">${escapeHtml(p.data_plan || '—')}</div></div>
      </div>
    `;
    openModal(planDetailsModal);
  }

  function openConfirm(){
    confirmDetails.textContent = `${currentNetworkName} — ${selectedPlan?.name || ''} — ${money(selectedPlan?.price)}`;
    buyPhone.value = '';
    buyError.classList.add('hidden');
    openModal(confirmModal);
  }

  $('#proceedPinBtn').addEventListener('click', () => {
    const normalized = normalizePhone(buyPhone.value.trim());
    if (!/^\d{11,15}$/.test(normalized)){
      buyError.textContent = 'Enter a valid phone number';
      buyError.classList.remove('hidden');
      return;
    }
    buyError.classList.add('hidden');
    closeModal(confirmModal);

    pinErr.classList.add('hidden');
    pinInput.value = '';
    openModal(pinModal);
    pinInput.focus();

    $('#confirmBuyBtn').onclick = async () => {
      const pin = (pinInput.value || '').trim();
      if (!/^\d{4}$/.test(pin)){
        pinErr.textContent = 'Enter a valid 4‑digit PIN';
        pinErr.classList.remove('hidden');
        return;
      }
      pinErr.classList.add('hidden');

      closeModal(pinModal);
      openModal(processingModal);
      try{
        const resp = await fetch('/api/rbs/purchase', {
          method: 'POST',
          headers: { 'Content-Type':'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            network: currentNetworkId,
            data_plan: selectedPlan.data_plan, quoted_price:selectedPlan.price,requestId:(selectedPlan.reference ||= crypto.randomUUID()),
            phone: normalizePhone(buyPhone.value.trim()),
            pin
          })
        });
        const d = await resp.json();
        closeModal(processingModal);

        if(d.status==='PROCESSING'||d.status==='DUPLICATE'||resp.status>=500){toast('Check your transaction history before trying again.');return;}
        if (!resp.ok || d.success === false) {
          toast(d.msg || 'Purchase failed');
          return;
        }

        // SUCCESS or PROCESSING
        if (String(d.status).toUpperCase() === 'SUCCESS') {
          toast('Order successful');
        } else {
          toast('Order received. Processing…');
        }
        Common?.loadDashboardPieces && Common.loadDashboardPieces();
        await loadRecentTx();
      }catch{
        closeModal(processingModal);
        toast('Check transaction history before trying again.');
      }finally{
        pinInput.value = '';
      }
    };
  });

  // Search debounce
  (function(){
    let t = null;
    searchInput.addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderPlans, 200); });
  })();

  // Network change
  netGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.net-card');
    if (!card) return;
    $$('.net-card', netGrid).forEach(n => n.classList.remove('active'));
    card.classList.add('active');
    currentNetworkId = Number(card.getAttribute('data-net-id'));
    currentNetworkName = card.getAttribute('data-net-name');
    loadPlans(currentNetworkId);
  });

  // Recent DATA purchases
  async function loadRecentTx(){
    recentTxBox.innerHTML = '<div class="text-center py-3"><span class="spinner-border spinner-border-sm"></span><span class="ms-2">Loading...</span></div>';
    try{
      const r = await fetch('/api/transactions?type=data&limit=5', { credentials:'include' });
      const out = await r.json();
      const items = out.success ? (out.transactions || out.data || []) : [];
      if (!items.length){
        recentTxBox.innerHTML = '<div class="text-center py-2 small-muted">No recent data purchases.</div>';
        return;
      }
      recentTxBox.innerHTML = items.slice(0,5).map(tx=>{
        const when = tx.created_at ? new Date(tx.created_at).toLocaleString() : '';
        const amt = money(tx.amount);
        const s = String(tx.status || '').toUpperCase();
        const cls = s==='SUCCESS' ? 'status-success' : (s==='PROCESSING'||s==='PENDING') ? 'status-pending' : s==='REFUNDED' ? 'status-refunded' : 'status-failed';
        const phone = tx.phone || tx.customer_id || '';
        const prod = tx.product || 'Data';
        return `<div class="tx-item mb-2">
          <div class="d-flex justify-content-between align-items-start">
            <div>
              <div class="fw-semibold">${escapeHtml(prod)}</div>
              <div class="small-muted">${escapeHtml(when)}${phone?' • '+escapeHtml(phone):''}</div>
            </div>
            <div class="text-end">
              <div class="fw-bold text-accent">${amt}</div>
              <span class="status-pill ${cls}">${escapeHtml(s)}</span>
            </div>
          </div>
        </div>`;
      }).join('');
    }catch{
      recentTxBox.innerHTML = '<div class="text-danger p-2">Failed to load.</div>';
    }
  }

  function escapeHtml(s=''){ return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }

  // Close overlays on backdrop click (already handled above per modal)
  [confirmModal, pinModal, processingModal].forEach(mod => {
    mod.addEventListener('click', e => { if (e.target === mod) closeModal(mod); });
  });

  // Init
  const hour = new Date().getHours();
  $('#greetingText').textContent = (hour<12?'Good morning':hour<17?'Good afternoon':'Good evening')+'!';
  await loadPlans(currentNetworkId); // default MTN
  await loadRecentTx();
});
