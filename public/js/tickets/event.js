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

  if (!eventId) { CafeUI.alert('Missing event id'); location.href='/tickets'; return; }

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
              <div class="fw-bold" style="color:${t.color_hex || '#fff'}">${t.name}</div>
              <div class="small-muted">${t.level || ''}</div>
            </div>
            ${badge}
          </div>
          <div class="mt-2" style="color:var(--accent); font-weight:800">${price}</div>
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
      return `<option value="${t.id}" data-price="${price}" ${disabled}>${t.name} — ₦${price} (${remaining} left)</option>`;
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

  buyBtn.addEventListener('click', async () => {
    buyMsg.textContent = '';
    buyBtn.disabled = true;
    try {
      const ticket_type_id = Number(typeSelect.value);
      const quantity = Math.max(1, Number(qty.value));
      const r = await fetch('/api/tickets/purchase', {
        method: 'POST', headers: { 'Content-Type':'application/json' }, credentials:'include',
        body: JSON.stringify({ ticket_type_id, quantity })
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.msg || 'Failed');
      buyMsg.textContent = `Success! Issued ${j.tickets.length} ticket(s). See My Tickets to show QR.`;
      buyMsg.style.color = '#22c55e';
      // refresh types remaining
      await loadEvent();
    } catch (e) {
      buyMsg.textContent = e.message || 'Purchase failed';
      buyMsg.style.color = '#ef4444';
    } finally {
      buyBtn.disabled = false;
    }
  });

  loadEvent();
})();
