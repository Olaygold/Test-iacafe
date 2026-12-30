
document.addEventListener('DOMContentLoaded', () => {
  // Greeting
  (function greet() {
    const h = new Date().getHours();
    const el = document.getElementById('greetingText');
    if (el) el.textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + '!';
  })();

  // Elements
  const networkGrid = document.getElementById('networkGrid');
  const plansStatus = document.getElementById('plansStatus');
  const plansGrid = document.getElementById('plansGrid');
  const planSearch = document.getElementById('planSearch');
  const refreshPlans = document.getElementById('refreshPlans');
  const recentDataBox = document.getElementById('recentData');
  const recentTxBox = document.getElementById('recentTx');

  // Modals
  const confirmModal = document.getElementById('ckConfirmModal');
  const confirmDetails = document.getElementById('confirmDetails');
  const buyPhoneCK = document.getElementById('buyPhoneCK');
  const buyError = document.getElementById('buyError');
  const proceedPinBtn = document.getElementById('proceedPinBtn');
  const cancelConfirmBtn = document.getElementById('cancelConfirmBtn');

  const pinModal = document.getElementById('ckPinModal');
  const pinInput = document.getElementById('pinInput');
  const pinErr = document.getElementById('pinErr');
  const confirmBuyBtn = document.getElementById('confirmBuyBtn');
  const cancelPinBtn = document.getElementById('cancelPinBtn');

  const processingModal = document.getElementById('processingModal');
  const statusToast = document.getElementById('statusToast');

  // State
  let currentNetwork = '01'; // MTN default
  let plans = [];
  let selectedPlan = null;

  // Helpers
  const money = n => '₦' + Number(n || 0).toLocaleString();
  function openModal(node){ node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node){ node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }
  function toast(text){ if (!statusToast) return; statusToast.textContent = text; statusToast.classList.remove('hidden'); setTimeout(()=>statusToast.classList.add('hidden'), 3500); }
  function normalizePhone(raw){
    let d = String(raw || '').replace(/\D+/g, '');
    if (d.startsWith('234')) d = '0' + d.slice(3);
    if (d.startsWith('+234')) d = '0' + d.slice(4);
    if (d.length === 10) d = '0' + d;
    return d;
  }
  function escapeHtml(s=''){ return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }

  // Header + recent from dashboard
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

      // Recent transactions
      recentTxBox.innerHTML = '';
      const txs = d.transactions || [];
      if (!txs.length){
        recentTxBox.innerHTML = '<div class="text-center py-3 text-muted">No recent transactions</div>';
      } else {
        txs.forEach(tx => {
          const cls = tx.status === 'success' ? 'status-success' :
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
                <span class="status-pill ${cls}">${escapeHtml(tx.status || '')}</span>
              </div>
            </div>`;
          recentTxBox.appendChild(el);
        });
      }
    }catch{
      document.getElementById('userNameHeader').textContent = 'Welcome';
      document.getElementById('walletHeader').textContent = money(0);
      recentTxBox.innerHTML = '<div class="text-danger p-2">Failed to load transactions</div>';
    }
  }

  // Recent DATA purchases
  async function loadRecentData(){
    recentDataBox.innerHTML = '<span class="spinner-border spinner-border-sm"></span><span class="ms-2">Loading...</span>';
    try{
      let r = await fetch('/api/transactions?type=DATA&limit=5');
      let out = await r.json();
      let items = out.success ? (out.transactions || out.data || []) : [];
      if (!items.length){ recentDataBox.textContent = 'No recent data purchases.'; return; }
      recentDataBox.innerHTML = items.slice(0,5).map(tx=>{
        const when = tx.created_at ? new Date(tx.created_at).toLocaleString() : '';
        const amt = money(tx.amount);
        const s=IAState.label(tx.status),tone=IAState.tone(tx.status);
        const cls=tone==='success'?'text-success':tone==='pending'?'text-warning':tone==='failed'?'text-danger':'text-info';
        const phone = tx.phone || tx.customer_id || '';
        const prod = tx.product || 'Data';
        return `<div class="d-flex justify-content-between border-bottom border-light border-opacity-10 py-1">
          <div><div class="fw-semibold">${escapeHtml(prod)}</div><div class="opacity-75">${escapeHtml(when)}${phone?' • '+escapeHtml(phone):''}</div></div>
          <div class="text-end"><div class="fw-bold">${amt}</div><div class="${cls}">${escapeHtml(s)}</div></div>
        </div>`;
      }).join('');
    }catch{
      recentDataBox.innerHTML = '<span class="text-danger">Failed to load.</span>';
    }
  }

  // Plans
  function setSkeletonTiles(n=8){
    plansGrid.innerHTML = '';
    for (let i=0;i<n;i++){ const sk=document.createElement('div'); sk.className='skeleton'; plansGrid.appendChild(sk); }
  }

  async function loadPlans(network){
    selectedPlan = null;
    setSkeletonTiles(8);
    plansStatus.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Loading plans...';
    try{
      const r = await fetch('/api/data/ck/plans?network=' + encodeURIComponent(network), { credentials:'include' });
      const d = await r.json();
      if (!d.success) throw new Error(d.msg || 'Failed to load plans');

      plans = Array.isArray(d.plans) ? d.plans : [];
      if (!plans.length){
        plansGrid.innerHTML = '<div class="center-note">No plans for this network.</div>';
        plansStatus.textContent = '0 plan';
        return;
      }
      plansStatus.textContent = `${plans.length} plan(s)`;
      renderPlans();
    }catch(e){
      plansGrid.innerHTML = '<div class="center-note">Failed to load plans.</div>';
      plansStatus.innerHTML = `<span class="text-danger">${e.message || 'Error'}</span>`;
    }
  }

  function renderPlans(){
    const q = (planSearch.value || '').trim().toLowerCase();
    const list = plans.filter(p =>
      !q ||
      (String(p.name || '').toLowerCase().includes(q)) ||
      (String(p.plan_code || '').toLowerCase().includes(q))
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
          <div><span class="network-tag">${escapeHtml(currentNetwork)}</span></div>
          <div class="text-end"><div class="plan-price">${money(p.price)}</div></div>
        </div>
        <div class="plan-name text-truncate">${escapeHtml(p.name || 'Plan')}</div>
        <div class="plan-meta">${escapeHtml(p.validity || '')}${p.category ? ' • '+escapeHtml(p.category) : ''} • ID: ${escapeHtml(p.plan_code || '')}</div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-sm btn-outline-light w-50" data-action="details">Details</button>
          <button class="btn btn-sm btn-brand w-50" data-action="buy">Buy</button>
        </div>
      `;
      el.querySelector('[data-action="details"]').addEventListener('click', () => {
        Atlas.toast(`${currentNetwork} — ${p.name}\nPrice: ${money(p.price)}\n${p.validity || ''}${p.category ? ' • ' + p.category : ''}\nService ID: ${p.plan_code}`);
      });
      el.querySelector('[data-action="buy"]').addEventListener('click', () => {
        selectedPlan = { request_id:crypto.randomUUID(),plan_code: p.plan_code, name: p.name, price: Number(p.price) };
        openConfirm();
      });
      plansGrid.appendChild(el);
    });
  }

  // Confirm → PIN → Buy (phone collected in confirm modal)
  function openConfirm(){
    confirmDetails.textContent = `${currentNetwork} — ${selectedPlan?.name || ''} — ${money(selectedPlan?.price)}`;
    buyPhoneCK.value = '';
    buyError.classList.add('hidden');
    openModal(confirmModal);
  }
  cancelConfirmBtn.addEventListener('click', () => closeModal(confirmModal));

  proceedPinBtn.addEventListener('click', () => {
    const normalized = normalizePhone(buyPhoneCK.value.trim());
    if (!/^0\d{10}$/.test(normalized)){
      buyError.textContent = 'Enter a valid phone number';
      buyError.classList.remove('hidden');
      return;
    }
    buyError.classList.add('hidden');
    closeModal(confirmModal);

    pinErr.classList.add('hidden');
    pinInput.value = '';
    Atlas.review(pinModal,currentNetwork,selectedPlan.name,normalized,selectedPlan.price);
    openModal(pinModal);
    pinInput.focus();

    // One-time handler for confirm
    confirmBuyBtn.onclick = async () => {
      const pin = (pinInput.value || '').trim();
      if (!/^\d{4}$/.test(pin)){
        pinErr.textContent = 'Enter a valid 4‑digit PIN';
        pinErr.classList.remove('hidden');
        return;
      }
      pinErr.classList.add('hidden');

      closeModal(pinModal);
      if(processingModal.dataset.busy)return;
    processingModal.dataset.busy='true';
    openModal(processingModal);
      try{
        const r = await Atlas.checkout('/api/data/ck/buy', {
          method: 'POST',
          headers: { 'Content-Type':'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            mobile_network: currentNetwork,request_id:selectedPlan.request_id,quoted_price:selectedPlan.price,
            data_plan: selectedPlan.plan_code,
            mobile_number: normalized,
            pin
          })
        });
        const d = await r.json();
        closeModal(processingModal);

        const result=Atlas.payment(r,d);
        if (['success','pending','refunded'].includes(result)){
          if (window.App?.loadHeader) await window.App.loadHeader();
          await loadDashboard();
          await loadRecentData();
        }
      }catch{
        closeModal(processingModal);
        Atlas.payment();
      } finally {
        delete processingModal.dataset.busy;
      pinInput.value = '';
      }
    };
  });

  cancelPinBtn.addEventListener('click', () => closeModal(pinModal));

  // Search + Refresh
  (function(){
    let t = null;
    planSearch.addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderPlans, 200); });
    refreshPlans.addEventListener('click', () => loadPlans(currentNetwork));
  })();

  // Network change
  networkGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.net-card');
    if (!card) return;
    networkGrid.querySelectorAll('.net-card').forEach(n => n.classList.remove('active'));
    card.classList.add('active');
    currentNetwork = card.getAttribute('data-net');
    loadPlans(currentNetwork);
  });

  // Copy UID fallback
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
  loadPlans(currentNetwork); // MTN default
});
