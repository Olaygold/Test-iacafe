(async () => {
  const params = new URLSearchParams(location.search);
  const eventId = Number(params.get('id'));
  const evName = document.getElementById('evName');
  const evMeta = document.getElementById('evMeta');
  const evDesc = document.getElementById('evDesc');
  const eventWrap = document.getElementById('eventWrap');
  const lockedPanel = document.getElementById('lockedPanel');
  const accessCode = document.getElementById('accessCode');
  const unlockBtn = document.getElementById('unlockBtn');
  const unlockMsg = document.getElementById('unlockMsg');
  const typesWrap = document.getElementById('typesWrap');
  const buyBox = document.getElementById('buyBox');
  const typeSelect = document.getElementById('typeSelect');
  const qty = document.getElementById('qty');
  const buyBtn = document.getElementById('buyBtn');
  const feeLine = document.getElementById('feeLine');
  const buyMsg = document.getElementById('buyMsg');

  if (!eventId) {evName.textContent='Choose an event';evMeta.replaceChildren(Atlas.link('Browse upcoming events →','/tickets'));return}
  const escape=v=>{const e=document.createElement('span');e.textContent=String(v??'');return e.innerHTML};

  let eventData = null;
  let types = [];

  async function loadEvent() {
    const r = await fetch(`/api/tickets/events/${eventId}`, { credentials: 'include' });
    if (r.status === 403) {
      lockedPanel.classList.remove('hidden');
      eventWrap.classList.add('hidden');
      return;
    }
    const j = await r.json();
    if (!j.success) { evName.textContent = 'Event'; evMeta.textContent = 'Failed to load'; return; }
    const e = j.event;
    eventData = e;
    types = j.ticket_types || [];

    evName.textContent = e.name;
    evMeta.textContent = `${e.venue || 'TBA'} • ${new Date(e.starts_at).toLocaleString()}`;
    evDesc.textContent = e.description || '';

    renderTypes();
    renderCheckout();
    lockedPanel.classList.add('hidden');
    eventWrap.classList.remove('hidden');
  }

  function typeCard(t) {
    const remaining = t.quantity_total - t.quantity_sold;
    const sold = remaining <= 0;
    const badge = sold ? '<span class="badge bg-danger">Sold out</span>' : `<span class="badge bg-info">${remaining} left</span>`;
    const price = Number(t.price).toLocaleString(undefined, { style:'currency', currency:'NGN' });
    return `
      <div class="col-12 col-md-6 col-lg-4">
        <div class="card p-3 text-start">
          <div class="d-flex justify-content-between">
            <div>
              <div class="fw-bold" data-tone="label">${escape(t.name)}</div>
              <div class="small-muted">${escape(t.level)}</div>
            </div>
            ${badge}
          </div>
          <div class="mt-2" data-ui="s9df35aff">${price}</div>
        </div>
      </div>
    `;
  }

  function renderTypes() {
    typesWrap.innerHTML = types.length ? types.map(typeCard).join('') : '<div class="small-muted">No tickets yet</div>';
  }

  function renderCheckout() {
    if (!types.length) { buyBox.classList.add('hidden'); return; }
    buyBox.classList.remove('hidden');
    typeSelect.innerHTML = types.map(t => {
      const remaining = t.quantity_total - t.quantity_sold;
      const disabled = remaining <= 0 ? 'disabled' : '';
      const price = Number(t.price).toFixed(2);
      return `<option value="${Number(t.id)}" data-price="${price}" ${disabled}>${escape(t.name)} — ₦${price} (${remaining} left)</option>`;
    }).join('');
    updateFeeLine();
  }

  function updateFeeLine() {
    const sel = typeSelect.selectedOptions[0];
    if (!sel) return;
    const price = Number(sel.dataset.price || 0);
    const count = Math.max(1, Number(qty.value));
    const total = price * count;
    const fee = +(total * 0.02).toFixed(2);
    const net = +(total - fee).toFixed(2);
    feeLine.textContent = `Total: ₦${total.toFixed(2)} • Platform fee (2%): ₦${fee.toFixed(2)} • Organizer receives: ₦${net.toFixed(2)}`;
  }

  typeSelect.addEventListener('change', updateFeeLine);
  qty.addEventListener('input', updateFeeLine);

  unlockBtn?.addEventListener('click', async () => {
    unlockMsg.textContent = '';
    const code = (accessCode.value || '').trim();
    if (!code) { unlockMsg.textContent = 'Enter a code'; return; }
    const r = await fetch(`/api/tickets/events/${eventId}/unlock`, {
      method:'POST', headers:{ 'Content-Type':'application/json' }, credentials:'include',
      body: JSON.stringify({ code })
    });
    const j = await r.json();
    if (j.success) { await loadEvent(); }
    else { unlockMsg.textContent = j.msg || 'Invalid code'; }
  });

  buyBtn.addEventListener('click',async()=>{
    const sel=typeSelect.selectedOptions[0],ticket_type_id=Number(typeSelect.value),quantity=Number(qty.value);
    if(!sel||sel.disabled||!Number.isSafeInteger(quantity)||quantity<1)return Atlas.toast('Select an available ticket and enter a whole quantity.','warning');
    const total=quantity*Number(sel.dataset.price);
    if(!Number.isFinite(total)||total<0)return;
    if(!await Atlas.confirm(`${eventData.name}\n${sel.textContent}\nQuantity: ${quantity}\nPlatform fee (included): ${Atlas.money(total*.02)}\nTotal debit: ${Atlas.money(total)}`,'Review ticket purchase'))return;
    const field=document.getElementById('ticketPin'),pin=field.value;
    if(total>0&&!/^\d{4}$/.test(pin)){buyMsg.textContent='Enter your 4-digit wallet PIN.';field.focus();return}
    field.value='';buyBtn.disabled=true;buyMsg.textContent='Processing…';buyMsg.setAttribute('role','status');
    try{
      const r=await fetch('/api/tickets/purchase',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({nonce:crypto.randomUUID(),pin,ticket_type_id,quantity,quoted_price:Number(sel.dataset.price)})});
      const j=await r.json();
      if(r.ok&&r.status!==202&&j.success===true&&j.tickets?.length===quantity){buyMsg.replaceChildren(Atlas.link(`${quantity} ticket(s) issued. Open My Tickets →`,'/tickets/mine'));return}
      if(r.status>=400&&r.status<500){buyMsg.textContent=j.msg||'Check your ticket details.';buyBtn.disabled=false;return}
      throw Error();
    }catch{buyMsg.textContent='Not confirmed. Check My Tickets and History before retrying.'}
  });
  loadEvent().catch(()=>{evMeta.textContent='Event unavailable. Please refresh.'});
})();
