(async () => {
  const safeText=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const wrap = document.getElementById('eventsWrap');
  const searchBox = document.getElementById('searchBox');
  const goEventId = document.getElementById('goEventId');
  const goBtn = document.getElementById('goBtn');

  goBtn.addEventListener('click', () => {
    const id = Number(goEventId.value);
    if (id > 0) location.href = `/tickets/event?id=${id}`;
  });

  function cardTpl(e){
    const when = new Date(e.starts_at).toLocaleString();
    const vis = e.visibility;
    const badge = vis === 'private' ? '<span class="badge bg-warning ms-1">Private</span>'
                : vis === 'unlisted' ? '<span class="badge bg-secondary ms-1">Unlisted</span>'
                : '<span class="badge bg-success ms-1">Public</span>';
    const types = (e.ticket_types||[]).map(t => {
      const rem = (t.quantity_total - t.quantity_sold);
      const soldout = rem <= 0 ? '<span class="badge bg-danger">Sold out</span>' : `<span class="badge bg-info">${rem} left</span>`;
      return `<div class="d-flex justify-content-between small mt-1">
        <span>${safeText(t.name)}</span><span>${soldout}</span>
      </div>`;
    }).join('');
    return `
      <div class="col-12 col-md-6 col-lg-4">
        <a class="card-link" href="/tickets/event?id=${e.id}">
          <div class="card p-3 text-start">
            <div class="d-flex justify-content-between align-items-center">
              <h5 class="mb-1" data-ui="sa16a100f">${safeText(e.name)}</h5>
              ${badge}
            </div>
            <div class="small-muted">${safeText(e.venue || 'TBA')} • ${when}</div>
            <hr class="soft" />
            ${types || '<div class="small-muted">No ticket types yet</div>'}
            <div class="mt-2"><span class="btn-brand btn-sm">View</span></div>
          </div>
        </a>
      </div>
    `;
  }

  let all = [];
  async function load(){
    wrap.innerHTML = '<div class="text-center py-4"><span class="spinner-border spinner-border-sm"></span> Loading...</div>';
    const r = await fetch('/api/tickets/events', { credentials:'include' });
    const json = await r.json();
    if (!json.success) { wrap.innerHTML = '<div class="text-center py-4">Failed to load events</div>'; return; }
    all = json.events || [];
    render(all);
  }
  function render(list){
    const q = (searchBox.value || '').toLowerCase();
    const f = !q ? list : list.filter(e => (e.name||'').toLowerCase().includes(q) || (e.venue||'').toLowerCase().includes(q));
    wrap.innerHTML = f.length ? f.map(cardTpl).join('') : '<div class="text-center py-4">No events found</div>';
  }

  searchBox.addEventListener('input', () => render(all));
  load().catch(()=>wrap.replaceChildren(Atlas.link('Unable to load events. Retry →','/tickets')));
})();
