// file: admin/assets/js/pages/manual-funding.js
document.addEventListener('DOMContentLoaded', () => {
  const toastEl = document.getElementById('toast');
  const showToast = (msg) => {
    if (!toastEl) return Atlas.toast(msg);
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    setTimeout(() => toastEl.classList.add('hidden'), 2600);
  };

  const fmtN = (n) => '₦' + Number(n || 0).toLocaleString();
  const toLocal = (ts) => {
    try { return new Date(ts).toLocaleString(); } catch { return ts || ''; }
  };

  // Elements
  const form = document.getElementById('mfForm');
  const btnSubmit = document.getElementById('mfSubmit');
  const resultEl = document.getElementById('mfResult');
  const logsBody = document.getElementById('logsBody');
  const refreshBtn = document.getElementById('refreshBtn');
  const reloadBtn = document.getElementById('reloadBtn');
  const limitSel = document.getElementById('limitSel');

  // Inputs
  const uidEl = document.getElementById('mfUid');
  const amountEl = document.getElementById('mfAmount');
  const channelEl = document.getElementById('mfChannel');
  const senderEl = document.getElementById('mfSender');
  const dateEl = document.getElementById('mfDate');
  const refEl = document.getElementById('mfRef');
  const phoneEl = document.getElementById('mfPhone');
  const noteEl = document.getElementById('mfNote');

  // Prefill UID from query (?uid=...)
  const qs = new URLSearchParams(location.search);
  const uidParam = qs.get('uid');
  if (uidParam) uidEl.value = uidParam;

  async function loadLogs() {
    const limit = Number(limitSel.value || 50);
    logsBody.innerHTML = `<tr><td colspan="6" class="small muted">Loading…</td></tr>`;
    try {
      const r = await fetch(`/api/admin/manual-funding/recent?limit=${limit}`, { credentials: 'include' });
      const d = await r.json();
      if (!d?.success) throw new Error('Failed');
      const items = d.items || [];
      if (!items.length) {
        logsBody.innerHTML = `<tr><td colspan="6" class="small muted">No manual funding records.</td></tr>`;
        return;
      }
      logsBody.innerHTML = items.map(row => {
        const msg = row.message || '';
        const before = fmtN(row.balance_before || 0);
        const after = fmtN(row.balance_after || 0);
        return `
          <tr>
            <td>${toLocal(row.created_at)}</td>
            <td>${row.uid}</td>
            <td><b>${fmtN(row.amount)}</b></td>
            <td class="small">${row.transaction_ref || ''}</td>
            <td class="small">${msg}</td>
            <td class="small">${before} → ${after}</td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      logsBody.innerHTML = `<tr><td colspan="6" class="small muted">Failed to load logs</td></tr>`;
    }
  }

  async function creditWallet(e) {
    e.preventDefault();
    const uid = (uidEl.value || '').trim();
    const amount = Number(amountEl.value || 0);
    const channel = (channelEl.value || '').trim();
    const sender_name = (senderEl.value || '').trim();
    const ref = (refEl.value || '').trim();
    const user_phone = (phoneEl.value || '').trim();
    const note = (noteEl.value || '').trim();
    const dtVal = dateEl.value ? new Date(dateEl.value) : null;
    const date_sent = dtVal && !isNaN(dtVal) ? dtVal.toISOString() : null;

    if (!uid) return showToast('UID is required');
    if (!amount || amount < 2000) return showToast('Minimum amount is ₦2,000');

    if(!ref||note.length<6)return showToast('Reference and reason required');
    if(!await Atlas.confirm(`Credit ${uid} with ${fmtN(amount)} for ${ref}?`))return;
    btnSubmit.disabled = true;
    const oldText = btnSubmit.textContent;
    btnSubmit.textContent = 'Crediting…';

    try {
      const r = await fetch('/api/admin/manual-funding/credit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          uid,
          amount,
          ref,
          channel,
          sender_name,
          date_sent,
          user_phone,
          note
        })
      });
      const d = await r.json();
      if (!d?.success) {
        showToast(d?.msg || 'Failed to credit');
        return;
      }
      const info = d.data || {};
      showToast('Wallet credited');
      resultEl.innerHTML = `
        <div>
          <div><b>Success.</b> ${uid} credited with <b>${fmtN(info.amount)}</b> (fee ₦0).</div>
          <div class="small muted">Ref: ${info.transaction_ref} • TxID: ${info.transaction_id}</div>
          <div class="small muted">Balance: ${fmtN(info.balance_before)} → <b>${fmtN(info.balance_after)}</b></div>
        </div>
      `;
      // Refresh logs
      loadLogs();
      // Keep form values in case you want to credit another; or reset if you prefer:
      // form.reset();
    } catch (err) {
      showToast('Server error');
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.textContent = oldText;
    }
  }

  form?.addEventListener('submit', creditWallet);
  refreshBtn?.addEventListener('click', loadLogs);
  reloadBtn?.addEventListener('click', loadLogs);
  limitSel?.addEventListener('change', loadLogs);

  // Initial
  loadLogs();
});
