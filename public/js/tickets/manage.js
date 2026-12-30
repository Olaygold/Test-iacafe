(() => {
  const safeText=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const createBtn = document.getElementById('createBtn');
  const createMsg = document.getElementById('createMsg');
  const myEvents = document.getElementById('myEvents');
  const selInfo = document.getElementById('selInfo');
  const typesList = document.getElementById('typesList');
  const inviteOut = document.getElementById('inviteOut');
  const staffList = document.getElementById('staffList');
  const statsBox = document.getElementById('statsBox');

  const evName = document.getElementById('evName');
  const evVenue = document.getElementById('evVenue');
  const evStart = document.getElementById('evStart');
  const evEnd = document.getElementById('evEnd');
  const evVis = document.getElementById('evVis');
  const evCode = document.getElementById('evCode');
  const evRe = document.getElementById('evRe');
  const evReUntil = document.getElementById('evReUntil');
  const evCapacity = document.getElementById('evCapacity');

  const ttName = document.getElementById('ttName');
  const ttPrice = document.getElementById('ttPrice');
  const ttQty = document.getElementById('ttQty');
  const ttLimit = document.getElementById('ttLimit');
  const ttColor = document.getElementById('ttColor');
  const ttSound = document.getElementById('ttSound');
  const ttVoice = document.getElementById('ttVoice');
  const addTypeBtn = document.getElementById('addTypeBtn');
  const typeMsg = document.getElementById('typeMsg');
  const staffRole = document.getElementById('staffRole');
  const inviteBtn = document.getElementById('inviteBtn');

  let selectedEventId = null;
  function selectLink(){const url=location.origin+'/tickets/event?id='+selectedEventId;selInfo.replaceChildren(Atlas.link('Event #'+selectedEventId+' ↗ ',url),Atlas.link(' Share QR →','/qr#'+encodeURIComponent(url)));}

  async function loadMyEvents(){
    const r = await fetch('/api/tickets/events', { credentials:'include' });
    const j = await r.json();
    const mine = (j.events||[]).filter(e => e.can_manage); // already includes your owned+staff+public
    myEvents.innerHTML = mine.length ? mine.map(e => `
      <div class="tx-item mb-2 d-flex justify-content-between align-items-center">
        <div>
          <div class="fw-bold">${safeText(e.name)}</div>
          <div class="small-muted">${safeText(e.venue||'TBA')} • ${new Date(e.starts_at).toLocaleString()}</div>
        </div>
        <button class="btn-brand btn-sm" data-eid="${e.id}">Select</button>
      </div>`).join('') : '<div class="small-muted">No events yet</div>';
  }

  myEvents.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-eid]');
    if (!btn) return;
    selectedEventId = Number(btn.getAttribute('data-eid'));
    selectLink();
    await refreshSelected();
  });

  async function refreshSelected(){
    if (!selectedEventId) return;
    // types
    const tr = await fetch(`/api/tickets/events/${selectedEventId}/ticket-types`, { credentials:'include' });
    const tj = await tr.json();
    typesList.innerHTML = (tj.ticket_types||[]).map(t => {
      const rem = t.quantity_total - t.quantity_sold;
      return `<div class="d-flex justify-content-between">
        <div>${safeText(t.name)} • ₦${Number(t.price).toFixed(2)} • Qty ${t.quantity_total} • Rem ${rem}</div>
      </div>`;
    }).join('') || '<div class="small-muted">No ticket types yet</div>';

    // staff
    const sr = await fetch(`/api/tickets/events/${selectedEventId}/staff`, { credentials:'include' });
    const sj = await sr.json();
    staffList.innerHTML = (sj.staff||[]).map(s => `
      <div class="d-flex justify-content-between tx-item mb-1">
        <div>${safeText(s.full_name || s.email || s.uid)} • <span class="badge bg-info">${s.role}</span></div>
        <button class="btn btn-sm btn-danger" data-rm="${safeText(s.uid)}">Remove</button>
      </div>`).join('') || '<div class="small-muted">No staff yet</div>';

    // stats
    const xr = await fetch(`/api/tickets/events/${selectedEventId}/stats`, { credentials:'include' });
    const xj = await xr.json();
    if (xj.success) {
      const t = xj.totals;
      const pt = xj.per_type || [];
      statsBox.innerHTML = `
        <div>Tickets total: <b>${t.tickets_total}</b> • Inside now: <b>${t.inside_now}</b> • Exited: <b>${t.exited_total}</b></div>
        <div class="mt-2">${pt.map(p => `<div>${safeText(p.name)}: issued ${p.issued_tickets} / ${p.quantity_total}, inside ${p.inside_now}</div>`).join('')}</div>
      `;
    }
  }

  staffList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-rm]');
    if (!btn || !selectedEventId) return;
    const uid = encodeURIComponent(btn.getAttribute('data-rm'));
    await fetch(`/api/tickets/events/${selectedEventId}/staff/${uid}`, { method:'DELETE', credentials:'include' });
    refreshSelected();
  });

  createBtn.addEventListener('click', async () => {
    createMsg.textContent = '';
    try {
      const body = {
        name: evName.value, venue: evVenue.value,
        starts_at: evStart.value ? new Date(evStart.value).toISOString() : null,
        ends_at: evEnd.value ? new Date(evEnd.value).toISOString() : null,
        visibility: evVis.value,
        access_code: evVis.value === 'private' ? evCode.value : null,
        reentry_policy: evRe.value,
        reentry_until: evRe.value === 'timed' && evReUntil.value ? new Date(evReUntil.value).toISOString() : null,
        capacity: evCapacity.value ? Number(evCapacity.value) : null
      };
      const r = await fetch('/api/tickets/events', {
        method:'POST', headers:{ 'Content-Type':'application/json' }, credentials:'include',
        body: JSON.stringify(body)
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.msg || 'Failed');
      createMsg.textContent = 'Event created! Add a ticket type below.';selectedEventId=Number(j.event.id);selectLink();await refreshSelected();
      createMsg.style.color = '#22c55e';
      await loadMyEvents();
    } catch (e) {
      createMsg.textContent = e.message;
      createMsg.style.color = '#ef4444';
    }
  });

  addTypeBtn.addEventListener('click', async () => {
    typeMsg.textContent = '';
    if (!selectedEventId) { typeMsg.textContent = 'Select event first'; return; }
    try {
      const body = {
        name: ttName.value, price: Number(ttPrice.value), quantity_total: Number(ttQty.value),
        per_user_limit: ttLimit.value ? Number(ttLimit.value) : null,
        color_hex: ttColor.value || null, sound_key: ttSound.value || null, voice_phrase: ttVoice.value || null
      };
      const r = await fetch(`/api/tickets/events/${selectedEventId}/ticket-types`, {
        method:'POST', headers:{ 'Content-Type':'application/json' }, credentials:'include',
        body: JSON.stringify(body)
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.msg || 'Failed');
      typeMsg.textContent = 'Added';
      typeMsg.style.color = '#22c55e';
      await refreshSelected();
    } catch (e) {
      typeMsg.textContent = e.message;
      typeMsg.style.color = '#ef4444';
    }
  });

  inviteBtn.addEventListener('click', async () => {
    inviteOut.textContent = '';
    if (!selectedEventId) { inviteOut.textContent = 'Select event first'; return; }
    const role = staffRole.value;
    const r = await fetch(`/api/tickets/events/${selectedEventId}/staff/invite`, {
      method:'POST', headers:{ 'Content-Type':'application/json' }, credentials:'include',
      body: JSON.stringify({ role })
    });
    const j = await r.json();
    if (j.success) {
      const input=document.createElement('input');input.className='form-control';input.readOnly=true;input.value=j.invite.url;input.setAttribute('aria-label','Staff invitation link');input.onclick=()=>input.select();inviteOut.replaceChildren('Staff invitation · select to copy',input);
    } else {
      inviteOut.textContent = j.msg || 'Failed';
    }
  });

  loadMyEvents();
})();
