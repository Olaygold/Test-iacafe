
// /js/data-jossyfey.js
document.addEventListener('DOMContentLoaded', () => {
  // Greeting
  (function greet() {
    const h = new Date().getHours();
    const el = document.getElementById('greetingText');
    if (el) el.textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + '!';
  })();

  // Elements
  const plansGrid     = document.getElementById('plansGrid');
  const typeChips     = document.getElementById('typeChips');
  const typeHint      = document.getElementById('typeHint');
  const planSearch    = document.getElementById('planSearch');
  const refreshPlans  = document.getElementById('refreshPlans');
  const recentDataBox = document.getElementById('recentData');

  // Details modal
  const detailsModal  = document.getElementById('planDetailsModal');
  const planTitle     = document.getElementById('planTitle');
  const planBody      = document.getElementById('planBody');
  const closePlanBtn  = document.getElementById('closePlanBtn');

  // Modals + fields
  const confirmModal     = document.getElementById('dataConfirmModal');
  const confirmDetails   = document.getElementById('confirmDetails');
  const buyPhone         = document.getElementById('buyPhone');
  const buyError         = document.getElementById('buyError');
  const proceedPinBtn    = document.getElementById('proceedPinBtn');
  const cancelConfirmBtn = document.getElementById('cancelConfirmBtn');

  const pinModal       = document.getElementById('dataPinModal');
  const buyPin         = document.getElementById('buyPin');
  const pinErr         = document.getElementById('pinErr');
  const confirmBuyBtn  = document.getElementById('confirmBuyBtn');
  const cancelPinBtn   = document.getElementById('cancelPinBtn');

  const processingModal = document.getElementById('processingModal');
  const statusToast     = document.getElementById('statusToast');

  // State
  const state = { network: null, type: null, plans: [], selectedPlan: null };

  // Helpers
  const money = n => '₦' + Number(n || 0).toLocaleString();
  function openModal(node){ node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node){ node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }
  function toast(text){
    if(!statusToast) return;
    statusToast.textContent = text;
    statusToast.classList.remove('hidden');
    statusToast.classList.add('animate-pop');
    setTimeout(()=>statusToast.classList.remove('animate-pop'),200);
    setTimeout(()=>statusToast.classList.add('hidden'), 3500);
  }
  function escapeHtml(s=''){ return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
  function normalizePhone(raw){
    let d=String(raw||'').replace(/\D+/g,'');
    if(d.startsWith('234')) d='0'+d.slice(3);
    if(d.startsWith('+234')) d='0'+d.slice(4);
    if(d.length===10) d='0'+d;
    return d;
  }

  // Header + drawer + recent summary
  async function loadDashboard() {
    try{
      const r = await fetch('/api/dashboard', { credentials:'include' });
      const d = await r.json();
      if (!d.success) throw 0;
      document.getElementById('userNameHeader').textContent = d.user.full_name;
      document.getElementById('walletHeader').textContent = money(d.user.balance);
      document.getElementById('userNameDrawer') && (document.getElementById('userNameDrawer').textContent = d.user.full_name);
      document.getElementById('userEmailDrawer') && (document.getElementById('userEmailDrawer').textContent = d.user.email);
      document.getElementById('userUIDDrawer') && (document.getElementById('userUIDDrawer').textContent = d.user.uid);
      document.getElementById('walletBalanceDrawer') && (document.getElementById('walletBalanceDrawer').textContent = money(d.user.balance));
    }catch{
      document.getElementById('userNameHeader').textContent = 'Welcome';
      document.getElementById('walletHeader').textContent = money(0);
    }
  }

  // Recent Data purchases (try provider=JO first, then generic fallback)
  async function loadRecentData(){
    recentDataBox.innerHTML = '<span class="spinner-border spinner-border-sm"></span><span class="ms-2">Loading...</span>';
    try{
      let r = await fetch('/api/transactions?type=data&provider=JO&limit=5');
      let out = await r.json();
      let items = out.success ? (out.transactions || out.data || []) : [];
      if (!items.length){
        r = await fetch('/api/transactions?type=data&limit=5');
        out = await r.json();
        items = out.success ? (out.transactions || out.data || []) : [];
      }
      if (!items.length){ recentDataBox.textContent = 'No recent data purchases.'; return; }
      recentDataBox.innerHTML = items.slice(0,5).map(tx=>{
        const when = tx.created_at ? new Date(tx.created_at).toLocaleString() : '';
        const amt = money(tx.amount);
        const s=IAState.label(tx.status),tone=IAState.tone(tx.status);
        const cls=tone==='success'?'text-success':tone==='pending'?'text-warning':tone==='failed'?'text-danger':'text-info';
        const prod = tx.product || 'Data';
        const phone = tx.phone || tx.customer_id || '';
        return `<div class="d-flex justify-content-between border-bottom border-light border-opacity-10 py-1">
          <div><div class="fw-semibold">${escapeHtml(prod)}</div><div class="opacity-75">${escapeHtml(when)}${phone?' • '+escapeHtml(phone):''}</div></div>
          <div class="text-end"><div class="fw-bold">${amt}</div><div class="${cls}">${escapeHtml(s)}</div></div>
        </div>`;
      }).join('');
    }catch{ recentDataBox.innerHTML = '<span class="text-danger">Failed to load.</span>'; }
  }

  // Types fetch (from Jossyfey)
  async function fetchTypes(network){
    typeChips.innerHTML = '';
    typeHint.textContent = 'Loading types...';
    try{
      const r = await fetch(`/api/jossyfey/plans?network=${encodeURIComponent(network)}`);
      const out = await r.json();
      if (!out.success) throw 0;
      const types = [...new Set((out.data || []).map(x => x.type).filter(Boolean))].sort();
      if (!types.length){ typeHint.textContent = 'No active types for this network'; return; }
      typeHint.textContent = 'Choose data type';
      typeChips.innerHTML = types.map(t => `<button type="button" class="chip" data-type="${escapeHtml(t)}"><i class="bi bi-collection"></i> ${escapeHtml(t)}</button>`).join('');
      typeChips.querySelectorAll('.chip').forEach(ch=>{
        ch.addEventListener('click', ()=>{
          typeChips.querySelectorAll('.chip').forEach(c=>c.classList.remove('active'));
          ch.classList.add('active');
          state.type = ch.dataset.type;
          loadPlans();
        });
      });
    }catch{ typeHint.textContent = 'Failed to load types'; }
  }

  // Plans fetch + render square tiles
  function setSkeletonTiles(n=8){
    plansGrid.innerHTML = '';
    for (let i=0;i<n;i++){ const sk = document.createElement('div'); sk.className = 'skeleton'; plansGrid.appendChild(sk); }
  }
  async function loadPlans(q=''){
    if (!state.network || !state.type){
      plansGrid.innerHTML = '<div class="center-note">Select a network and data type to load plans.</div>';
      return;
    }
    setSkeletonTiles(8);
    try{
      const params = new URLSearchParams({ network: state.network, type: state.type });
      if (q) params.set('q', q);
      const r = await fetch(`/api/jossyfey/plans?${params.toString()}`);
      const out = await r.json();
      if (!out.success) throw 0;
      state.plans = (out.data || []).sort((a,b)=> Number(a.amount_user) - Number(b.amount_user));
      renderPlans();
    }catch{
      plansGrid.innerHTML = '<div class="center-note">Failed to load plans.</div>';
    }
  }

  function renderPlans(){
    const q = (planSearch.value || '').trim().toLowerCase();
    const list = state.plans.filter(p => !q || (`${p.plan} ${p.service_id}`.toLowerCase().includes(q)));
    if (!list.length){ plansGrid.innerHTML = '<div class="center-note">No plans match your filter.</div>'; return; }
    plansGrid.innerHTML = '';
    list.forEach(p => {
      const el = document.createElement('div');
      el.className = 'data-card';
      const validity = p.validity ? String(p.validity) : '';
      el.innerHTML = `
        <div class="d-flex justify-content-between align-items-start mb-2">
          <div><span class="network-tag">${escapeHtml(state.network)}</span></div>
          <div class="text-end"><div class="plan-price">${money(p.amount_user)}</div></div>
        </div>
        <div class="plan-name text-truncate">${escapeHtml(p.plan || 'Plan')}</div>
        <div class="plan-meta">${escapeHtml(p.type || '')}${validity ? ' • '+escapeHtml(validity) : ''} • ID: ${escapeHtml(p.service_id || '')}</div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-sm btn-outline-light w-50" data-action="details">Details</button>
          <button class="btn btn-sm btn-brand w-50" data-action="buy">Buy</button>
        </div>
      `;
      // Plan Details modal (no alerts)
      el.querySelector('[data-action="details"]').addEventListener('click', () => {
        openPlanDetails({
          network: state.network,
          name: p.plan,
          price: p.amount_user,
          type: p.type,
          validity: p.validity,
          service_id: p.service_id
        });
      });
      el.querySelector('[data-action="buy"]').addEventListener('click', () => openConfirm(p));
      plansGrid.appendChild(el);
    });
  }

  function openPlanDetails(plan){
    planTitle.textContent = plan.name || 'Plan Details';
    const validity = plan.validity ? String(plan.validity) : '';
    planBody.innerHTML = `
      <div class="row g-2">
        <div class="col-6"><small class="small-muted">Network</small><div class="fw-bold">${escapeHtml(plan.network || '—')}</div></div>
        <div class="col-6"><small class="small-muted">Price</small><div class="fw-bold text-accent">${money(plan.price)}</div></div>
        <div class="col-6"><small class="small-muted">Type</small><div class="fw-bold">${escapeHtml(plan.type || '—')}</div></div>
        <div class="col-6"><small class="small-muted">Validity</small><div class="fw-bold">${escapeHtml(validity || '—')}</div></div>
        <div class="col-12"><small class="small-muted">Service ID</small><div class="fw-bold">${escapeHtml(plan.service_id || '—')}</div></div>
      </div>
    `;
    openModal(detailsModal);
  }

  // Close Details modal
  closePlanBtn.addEventListener('click', ()=> closeModal(detailsModal));
  detailsModal.addEventListener('click', (e)=>{ if (e.target === detailsModal) closeModal(detailsModal); });

  // Confirm → PIN → Purchase
  function openConfirm(plan){
    state.selectedPlan = plan;
    confirmDetails.textContent = `${state.network} — ${plan.plan} — ${money(plan.amount_user)}`;
    buyPhone.value = '';
    buyError.classList.add('hidden');
    openModal(confirmModal);
  }

  cancelConfirmBtn.addEventListener('click', () => closeModal(confirmModal));

  proceedPinBtn.addEventListener('click', () => {
    const phone = normalizePhone(buyPhone.value.trim());
    if (!/^\d{11,15}$/.test(phone)){
      buyError.textContent = 'Enter a valid phone number';
      buyError.classList.remove('hidden');
      return;
    }
    buyError.classList.add('hidden');
    closeModal(confirmModal);
    pinErr.classList.add('hidden');
    buyPin.value = '';
    Atlas.review(pinModal,state.network,state.selectedPlan.plan,phone,state.selectedPlan.amount_user);
    openModal(pinModal);
    buyPin.focus();
  });

  cancelPinBtn.addEventListener('click', () => closeModal(pinModal));

  confirmBuyBtn.addEventListener('click', async () => {
    if (!state.selectedPlan) return;
    const phone = normalizePhone(buyPhone.value.trim());
    const pin = (buyPin.value || '').trim();

    if (!/^\d{11,15}$/.test(phone)){ pinErr.textContent='Invalid phone'; pinErr.classList.remove('hidden'); return; }
    if (!/^\d{4}$/.test(pin)){ pinErr.textContent='Enter a valid 4‑digit PIN'; pinErr.classList.remove('hidden'); return; }
    pinErr.classList.add('hidden');

    closeModal(pinModal);
    if(processingModal.dataset.busy)return;
    processingModal.dataset.busy='true';
    openModal(processingModal);
    try{
      const res = await Atlas.checkout('/api/jossyfey/purchase', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        credentials:'include',
        body: JSON.stringify({ service_id: state.selectedPlan.service_id, requestId:(state.selectedPlan.reference ||= crypto.randomUUID()),quoted_price:Number(state.selectedPlan.amount_user),mobileNumber: phone, pin })
      });
      const out = await res.json();
      closeModal(processingModal);
      Atlas.payment(res,out);
      await loadDashboard();
      await loadRecentData();
      if (state.network && state.type) loadPlans(planSearch.value.trim());
    }catch{
      closeModal(processingModal);
      Atlas.payment();
    }finally{delete processingModal.dataset.busy;buyPin.value=''}
  });

  // Search debounce + refresh
  (function(){
    let t = null;
    planSearch.addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderPlans, 250); });
    refreshPlans.addEventListener('click', () => { if (state.network && state.type) loadPlans(planSearch.value.trim()); });
  })();

  // Network change
  document.querySelectorAll('input[name="network"]').forEach(radio => {
    radio.addEventListener('change', () => {
      state.network = radio.value;
      state.type = null;
      typeChips.innerHTML = '';
      typeHint.textContent = 'Loading types...';
      plansGrid.innerHTML = '<div class="center-note">Select a data type to continue.</div>';
      fetchTypes(state.network);
    });
  });

  // Copy UID in drawer
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = document.getElementById('userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try { await navigator.clipboard.writeText(uid); toast('UID copied'); } catch {}
    }
  });

  // Close overlays on backdrop click
  [confirmModal, pinModal].forEach(mod => {
    mod.addEventListener('click', e => { if (e.target === mod) closeModal(mod); });
  });

  // Init
  if (window.App?.loadHeader) window.App.loadHeader();
  loadDashboard();
  loadRecentData();
});
