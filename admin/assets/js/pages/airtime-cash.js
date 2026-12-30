/* IA-Café Admin • Airtime-to-Cash Page JS
   - Lists sales with filters
   - Lists unmatched SMS
   - Approve/Reject sales
   - Link SMS -> Sale
*/

(() => {
  const fmtMoney = (n) =>
    Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));

  const els = {
    salesBody: $('salesBody'),
    smsBody: $('smsBody'),
    status: $('s'),
    query: $('q'),
    loadSalesBtn: $('loadSales'),
    smsQuery: $('smsQ'),
    loadSMSBtn: $('loadSMS'),
    linkMask: $('linkMask'),
    closeLink: $('closeLink'),
    doLink: $('doLink'),
    linkSmsId: $('linkSmsId'),
    linkSaleId: $('linkSaleId'),
  };

  async function loadSales() {
    const body = els.salesBody;
    if (!body) return;
    body.innerHTML = `<tr><td colspan="11" class="muted">Loading…</td></tr>`;

    const p = new URLSearchParams();
    if (els.status?.value) p.set('s', els.status.value);
    if (els.query?.value)  p.set('q', els.query.value.trim());
    p.set('pageSize', '200');

    const { ok, data } = await window.Admin.fetchJSON('/api/airtime-cash/admin?' + p.toString(), { cache: 'no-store' });
    if (!ok || !data?.success) {
      body.innerHTML = `<tr><td colspan="11" class="muted">Failed to load</td></tr>`;
      return;
    }
    if (!Array.isArray(data.data) || data.data.length === 0) {
      body.innerHTML = `<tr><td colspan="11" class="muted">No records</td></tr>`;
      return;
    }

    const frag = document.createDocumentFragment();
    data.data.forEach((s) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${esc(new Date(s.created_at).toLocaleString())}</td>
        <td>${esc(s.request_id)}</td>
        <td>${esc(s.uid)}</td>
        <td>${esc(s.network)}</td>
        <td>₦${fmtMoney(s.expected_amount)}</td>
        <td>₦${fmtMoney(s.payout_amount)}</td>
        <td>${esc(s.expected_sender)}</td>
        <td>${esc(s.recipient_number)}</td>
        <td>${esc(s.status)}</td>
        <td class="small">${esc(s.message || '')}</td>
        <td data-ui="s83869a76">
          ${!['completed','rejected'].includes(s.status)
            ? `<button class="btn" ${s.matched_sms_id?'':'disabled title="Link a receipt first"'} data-approve="${s.id}">Approve</button>
               <button class="btn" data-reject="${s.id}">Reject</button>`
            : ''}
        </td>
      `;
      frag.appendChild(tr);
    });
    body.innerHTML = '';
    body.appendChild(frag);
  }

  async function loadSMS() {
    const body = els.smsBody;
    if (!body) return;
    body.innerHTML = `<tr><td colspan="7" class="muted">Loading…</td></tr>`;

    const p = new URLSearchParams();
    p.set('unmatched', '1');
    if (els.smsQuery?.value) p.set('q', els.smsQuery.value.trim());
    p.set('pageSize', '200');

    const { ok, data } = await window.Admin.fetchJSON('/api/airtime-cash/admin/sms?' + p.toString(), { cache: 'no-store' });
    if (!ok || !data?.success) {
      body.innerHTML = `<tr><td colspan="7" class="muted">Failed to load</td></tr>`;
      return;
    }
    if (!Array.isArray(data.data) || data.data.length === 0) {
      body.innerHTML = `<tr><td colspan="7" class="muted">No records</td></tr>`;
      return;
    }

    const frag = document.createDocumentFragment();
    data.data.forEach((s) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${esc(new Date(s.received_at).toLocaleString())}</td>
        <td>${esc(s.sender)}</td>
        <td>${s.parsed_amount ? '₦' + fmtMoney(s.parsed_amount) : ''}</td>
        <td>${esc(s.network || '')}</td>
        <td class="small">${esc(String(s.body || '').slice(0, 160))}</td>
        <td>${s.matched ? 'YES' : 'NO'}</td>
        <td data-ui="s54c2afb7"><button class="btn" data-link="${s.id}">Link</button></td>
      `;
      frag.appendChild(tr);
    });
    body.innerHTML = '';
    body.appendChild(frag);
  }

  // Approve/Reject actions
  async function approveSale(id, btn) {
    const reason=await Atlas.prompt('Describe the verification of the linked receipt before crediting.');if(!reason||reason.trim().length<6)return;
    const old = btn.textContent; btn.disabled = true; btn.textContent = 'Approving…';
    try {
      const { ok, data } = await window.Admin.fetchJSON('/api/airtime-cash/admin/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: Number(id),reason })
      });
      if (ok && data?.success) {
        window.Admin.toast('Approved');
        await loadSales();
      } else {
        Atlas.toast(data?.msg || 'Failed');
      }
    } catch (e) {
      Atlas.toast('Failed');
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  async function rejectSale(id, btn) {
    const reason=await Atlas.prompt('Reason for rejection');if(!reason||reason.trim().length<6)return;
    if (!await Atlas.confirm('Reject this sale?')) return;
    const old = btn.textContent; btn.disabled = true; btn.textContent = 'Rejecting…';
    try {
      const { ok, data } = await window.Admin.fetchJSON('/api/airtime-cash/admin/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: Number(id), reason })
      });
      if (ok && data?.success) {
        window.Admin.toast('Rejected');
        await loadSales();
      } else {
        Atlas.toast(data?.msg || 'Failed');
      }
    } catch (e) {
      Atlas.toast('Failed');
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  // Link modal
  function openLinkModal(smsId) {
    els.linkSmsId.textContent = String(smsId);
    els.linkSaleId.value = '';
    els.linkMask.classList.add('show');
    els.linkMask.setAttribute('aria-hidden', 'false');
  }
  function closeLinkModal() {
    els.linkMask.classList.remove('show');
    els.linkMask.setAttribute('aria-hidden', 'true');
  }

  async function doLink() {
    const sale_id = Number(els.linkSaleId.value);
    const sms_id = Number(els.linkSmsId.textContent);
    if (!sale_id || !sms_id) return Atlas.toast('Enter sale_id');

    const btn = els.doLink;
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Linking…';
    try {
      const { ok, data } = await window.Admin.fetchJSON('/api/airtime-cash/admin/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sale_id, sms_id })
      });
      if (ok && data?.success) {
        window.Admin.toast('Linked');
        closeLinkModal();
        await Promise.all([loadSales(), loadSMS()]);
      } else {
        Atlas.toast(data?.msg || 'Failed');
      }
    } catch {
      Atlas.toast('Failed');
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  function bindEvents() {
    // Load buttons
    els.loadSalesBtn?.addEventListener('click', loadSales);
    els.loadSMSBtn?.addEventListener('click', loadSMS);

    // Enter to search
    els.query?.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSales(); });
    els.smsQuery?.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSMS(); });

    // Sales table actions
    els.salesBody?.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const ap = t.closest('button[data-approve]');
      const rj = t.closest('button[data-reject]');
      if (ap) {
        const id = ap.getAttribute('data-approve');
        if (id) approveSale(id, ap);
      } else if (rj) {
        const id = rj.getAttribute('data-reject');
        if (id) rejectSale(id, rj);
      }
    });

    // SMS table link button
    els.smsBody?.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const lk = t.closest('button[data-link]');
      if (lk) {
        const id = lk.getAttribute('data-link');
        if (id) openLinkModal(id);
      }
    });

    // Modal interactions
    els.closeLink?.addEventListener('click', closeLinkModal);
    els.linkMask?.addEventListener('click', (e) => {
      if (e.target === els.linkMask) closeLinkModal();
    });
    els.doLink?.addEventListener('click', doLink);
  }

  async function init() {
    // Wait for Admin core (menu + theme) then highlight active
    await window.Admin.ready;
    window.Admin.setActive('/admin/airtime-cash');

    bindEvents();

    // Initial loads
    loadSales();
    loadSMS();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
