// file: /js/devdocs.js
(() => {
  // Include loader for offcanvas (same pattern site-wide)
  async function includePartials() {
    const nodes = document.querySelectorAll('[data-include]');
    await Promise.all([...nodes].map(async el => {
      try {
        const url = el.getAttribute('data-include');
        const r = await fetch(url, { credentials: 'include' });
        el.innerHTML = r.ok ? await r.text() : '';
      } catch { el.innerHTML = ''; }
    }));
  }

  // Toast helper (shared look)
  const toastEl = document.getElementById('toastx');
  function toast(msg='Copied', t=1400){
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    setTimeout(()=>{ toastEl.style.display = 'none'; }, t);
  }

  // Time greeting + year
  const hour = new Date().getHours();
  const g = (hour<12?'Good morning':hour<17?'Good afternoon':'Good evening')+'!';
  const gEl = document.getElementById('greetingText'); if (gEl) gEl.textContent = g;
  const yr = document.getElementById('yearNow'); if (yr) yr.textContent = new Date().getFullYear();

  // Hydrate base in code samples
  (function hydrateSamples(){
    const origin = window.location.origin;
    const base = `${origin}/devapi/v1`;
    document.querySelectorAll('.codebox pre').forEach(pre => {
      pre.textContent = pre.textContent
        .replaceAll('https://YOUR_DOMAIN/devapi/v1', base)
        .replaceAll('$BASE_URL', base)
        .replaceAll('YOUR_DOMAIN', origin.replace(/^https?:\/\//,''));
    });
  })();

  // Copy buttons
  document.addEventListener('click', async e=>{
    const btn = e.target.closest('.copy-btn');
    if (!btn) return;
    const sel = btn.getAttribute('data-copy');
    const el = sel ? document.querySelector(sel) : null;
    if (!el) return;
    try { await navigator.clipboard.writeText(el.innerText); toast('Copied'); } catch {}
  });

  // API helpers
  const base = () => `${window.location.origin}/devapi/v1`;
  const pretty = o => '<pre>'+ (typeof o==='string'? o : JSON.stringify(o,null,2)) +'</pre>';

  async function api(path, method, key, body){
    const headers = { 'Accept':'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let json; try { json = await res.json(); } catch { json = { raw: await res.text() }; }
    return { res: { ok: res.ok, status: res.status }, json };
  }

  // Try-It: whoami
  const btnWhoami = document.getElementById('btnWhoami');
  btnWhoami?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('whoamiOut');
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Loading...';
    const {res, json} = await api(base()+'/whoami','GET',key);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // Try-It: wallet
  const btnWallet = document.getElementById('btnWallet');
  btnWallet?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('walletOut');
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Fetching...';
    const {res, json} = await api(base()+'/wallet','GET',key);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // Try-It: variations
  const btnVariations = document.getElementById('btnVariations');
  btnVariations?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const prod = document.getElementById('varProduct').value;
    const svc = document.getElementById('varService').value.trim();
    const out = document.getElementById('variationsOut');
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Loading...';

    let url = base()+`/variations?product=${encodeURIComponent(prod)}`;
    if (svc) url += `&service_id=${encodeURIComponent(svc)}`;
    const {res, json} = await api(url, 'GET', key);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // Dashboard-like header data (optional; if session exists)
  (async function loadHeader(){
    try{
      const r = await fetch('/api/dashboard', { credentials: 'include' });
      if(!r.ok) throw 0;
      const d = await r.json();
      document.getElementById('userNameHeader').textContent = d.user.full_name;
      const bal = '₦' + Number(d.user.balance||0).toLocaleString();
      document.getElementById('walletHeader').textContent = bal;
    }catch(e){
      document.getElementById('userNameHeader').textContent = 'Developer API';
      document.getElementById('walletHeader').textContent = 'Docs';
    }
  })();

  // Budget Data – plans
  const btnBDPlans = document.getElementById('btnBDPlans');
  const bdPlansWrap = document.getElementById('bdPlans');
  let selectedPlanId = null;

  function planCardTpl(p){
    const id = p.data_plan;
    return `
      <div class="col-6 col-md-4">
        <div class="card p-2 h-100 ripple" role="button" tabindex="0" data-plan="${id}">
          <div class="fw-bold">${p.name}</div>
          <div class="small text-muted">${p.validity} • ${p.data_type}</div>
          <div class="mt-1 text-accent fw-bold">₦${Number(p.api_user_price).toFixed(2)}</div>
          <div class="small mt-1">Plan ID: ${id}</div>
        </div>
      </div>
    `;
  }

  btnBDPlans?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const net = Number(document.getElementById('bdNetwork').value||1);
    if(!key){ bdPlansWrap.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    bdPlansWrap.innerHTML = '<div class="text-center py-2"><span class="spinner-border spinner-border-sm"></span> Loading plans...</div>';

    const {res, json} = await api(base()+`/budget-data/plans?network_id=${net}`, 'GET', key);
    if (!res.ok || !json?.success){ bdPlansWrap.innerHTML = pretty({ response: res, body: json }); return; }

    const plans = json.data || [];
    if (!plans.length){ bdPlansWrap.innerHTML='<div class="small">No plans found.</div>'; return; }

    bdPlansWrap.innerHTML = plans.map(planCardTpl).join('');
    bdPlansWrap.querySelectorAll('[data-plan]').forEach(card=>{
      card.addEventListener('click', ()=>{
        selectedPlanId = Number(card.getAttribute('data-plan'));
        bdPlansWrap.querySelectorAll('.card').forEach(c=>c.classList.remove('border','border-warning'));
        card.classList.add('border','border-warning');
      });
      card.addEventListener('keydown', (e)=>{ if(e.key==='Enter') card.click(); });
    });
  });

  // Budget Data – buy
  const btnBDBuy = document.getElementById('btnBDBuy');
  btnBDBuy?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('bdOut');
    const phone = document.getElementById('bdPhone').value.trim();
    const reqId = document.getElementById('bdReq').value.trim();
    const net = Number(document.getElementById('bdNetwork').value||1);
    const live = document.getElementById('bdLive').checked;

    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    if(!live){ out.innerHTML='<span class="text-info">Tick the LIVE checkbox to proceed.</span>'; return; }
    if(!reqId || !phone || !selectedPlanId){ out.innerHTML='<span class="text-warning">Fill phone, request_id and select a plan</span>'; return; }

    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Creating order...';
    const body = { request_id: reqId, phone, data_plan: selectedPlanId, network_id: net, force: true };
    const {res, json} = await api(base()+'/budget-data','POST', key, body);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // VTU Data
  const btnData = document.getElementById('btnData');
  btnData?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('dataOut');
    const live = document.getElementById('dataLive').checked;
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    if(!live){ out.innerHTML='<span class="text-info">Tick the LIVE checkbox to proceed.</span>'; return; }

    const body = {
      request_id: document.getElementById('dataReq').value.trim(),
      phone: document.getElementById('dataPhone').value.trim(),
      service_id: document.getElementById('dataService').value.trim(),
      variation_id: document.getElementById('dataVar').value.trim(),
      force: true
    };
    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Sending...';
    const {res, json} = await api(base()+'/data','POST',key,body);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // VTU Airtime
  const btnAirtime = document.getElementById('btnAirtime');
  btnAirtime?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('airOut');
    const live = document.getElementById('airLive').checked;
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    if(!live){ out.innerHTML='<span class="text-info">Tick the LIVE checkbox to proceed.</span>'; return; }

    const body = {
      request_id: document.getElementById('airReq').value.trim(),
      phone: document.getElementById('airPhone').value.trim(),
      service_id: document.getElementById('airService').value.trim(),
      amount: Number(document.getElementById('airAmount').value),
      force: true
    };
    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Sending...';
    const {res, json} = await api(base()+'/airtime','POST',key,body);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // Requery
  const btnRequery = document.getElementById('btnRequery');
  btnRequery?.addEventListener('click', async ()=>{
    const key = document.getElementById('consoleApiKey').value.trim();
    const out = document.getElementById('rqOut');
    const id = document.getElementById('rqId').value.trim();
    if(!key){ out.innerHTML='<span class="text-warning">Enter your API key</span>'; return; }
    if(!id){ out.innerHTML='<span class="text-warning">Enter request_id</span>'; return; }

    out.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Checking...';
    const {res, json} = await api(base()+'/orders/'+encodeURIComponent(id), 'GET', key);
    out.innerHTML = pretty({ response: res, body: json });
  });

  // Init: include offcanvas and finalize header state
  includePartials().then(()=> {
    // No-op; offcanvas ready
  });
})();
