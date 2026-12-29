document.addEventListener('DOMContentLoaded', () => {
  const ngn = n => '₦' + Number(n || 0).toLocaleString();
  const fmt11 = v => String(v || '').replace(/\D+/g, '').slice(-11);

  const netRow = document.getElementById('netRow');
  const amountEl = document.getElementById('amount');
  const senderEl = document.getElementById('senderPhone');
  const payoutLine = document.getElementById('payoutLine');
  const feePercentLine = document.getElementById('feePercentLine');
  const recipientLine = document.getElementById('recipientLine');
  const instructionsBox = document.getElementById('instructionsBox');

  const createBtn = document.getElementById('createBtn');
  const resetBtn = document.getElementById('resetBtn');
  const copyRecipient = document.getElementById('copyRecipient');

  const reqBox = document.getElementById('reqBox');
  const noRequest = document.getElementById('noRequest');
  const reqIdTxt = document.getElementById('reqIdTxt');
  const reqNetTxt = document.getElementById('reqNetTxt');
  const reqAmtTxt = document.getElementById('reqAmtTxt');
  const reqPayoutTxt = document.getElementById('reqPayoutTxt');
  const reqRecTxt = document.getElementById('reqRecTxt');
  const reqSenderTxt = document.getElementById('reqSenderTxt');
  const statusLine = document.getElementById('statusLine');
  const statusMsg = document.getElementById('statusMsg');
  const iSentBtn = document.getElementById('iSentBtn');
  const refreshBtn = document.getElementById('refreshBtn');
  const copyRecipient2 = document.getElementById('copyRecipient2');

  // State
  let currentNet = 'MTN';
  let pollTimer = null;
  let currentReqId = localStorage.getItem('aircash_request_id') || null;

  let discounts={},recipients={},activeNets=new Set();

  // Load meta (discounts, recipients, active)
  (async function loadMeta() {
    try {
      const r = await fetch('/api/airtime-cash/meta', { cache: 'no-store' });
      const j = await r.json();
      if (j && j.success) {
        if (j.discounts) discounts = { ...discounts, ...j.discounts };
        if (j.recipients) recipients = { ...recipients, ...j.recipients };
        if (Array.isArray(j.active) && j.active.length) activeNets = new Set(j.active.map(String));
      }
    } catch {}
    hydrateNetworkCards();
    updatePreview();
    updateInstructions();
    resumeIfNeeded(); // try to resume last request
  })();

  // Network cards
  function hydrateNetworkCards() {
    document.querySelectorAll('.net-card').forEach(card => {
      const net = card.dataset.net;
      const isActive = activeNets.has(net) && !!recipients[net];
      card.classList.toggle('disabled', !isActive);
      card.querySelector('.state') && (card.querySelector('.state').textContent = isActive ? 'Active' : 'Inactive');

      const feePill = card.querySelector('.fee-pill');
      if (feePill) {
        const d = discounts[net];
        if (typeof d === 'number') {
          feePill.textContent = `${Number((d * 100).toFixed(2))}% fee`;
        }
      }
    });
    // Set initial recipient/fee for currentNet
    feePercentLine.textContent = `${Number(((discounts[currentNet] || 0) * 100).toFixed(2))}%`;
    recipientLine.textContent = recipients[currentNet] || '—';
  }

  // Choose network
  netRow.addEventListener('click', e => {
    const card = e.target.closest('.net-card');
    if (!card) return;
    if (card.classList.contains('disabled')) return;

    document.querySelectorAll('.net-card').forEach(n => n.classList.remove('active'));
    card.classList.add('active');

    currentNet = card.dataset.net;
    updatePreview();
    updateInstructions();
  });

  // Inputs
  amountEl.addEventListener('input', updatePreview);
  senderEl.addEventListener('input', e => { e.target.value = fmt11(e.target.value); });

  function updatePreview() {
    const amt = Number(amountEl.value || 0);
    const d = Number(discounts[currentNet] || 0);
    const payout = Math.max(0, +(amt * (1 - d)).toFixed(2));
    payoutLine.textContent = `Payout: ${ngn(payout)}`;
    feePercentLine.textContent = `${Number((d * 100).toFixed(2))}%`;
    recipientLine.textContent = recipients[currentNet] || '—';
  }

  // Instructions (general, codes may change; follow prompts)
  function updateInstructions() {
    const rec = recipients[currentNet] || 'Recipient';
    const examplePin = '1234';
    const exampleAmt = '1000';

    const unifiedQuick = `<span class="code-chip">*321*${rec}*${exampleAmt}*${examplePin}#</span>`;
    const fallbackMenu = `<span class="code-chip">Dial *321#</span> → Airtime Share → Enter recipient, amount, and your transfer PIN.`;

    const perNetNote = {
      MTN: 'MTN Airtime Share (Share & Sell).',
      GLO: 'Glo EasyShare.',
      AIRTEL: 'Airtel Me2U.',
      '9MOBILE': '9mobile airtime transfer.'
    }[currentNet] || 'Airtime transfer.';

    instructionsBox.innerHTML = `
      <div class="mb-2">
        <div class="fw-semibold text-white">${currentNet} • ${perNetNote}</div>
        <div class="small-muted">USSD codes occasionally change. If a direct code fails, use the menu method and follow on-screen prompts.</div>
      </div>

      <ol class="step-list">
        <li>Ensure you entered your Sender Phone correctly (the SIM you will transfer from).</li>
        <li>Transfer the airtime to: <b>${rec}</b></li>
        <li class="mt-1">Quick USSD (if supported on your line): ${unifiedQuick}</li>
        <li>Or use the menu method: ${fallbackMenu}</li>
        <li class="mt-1">If you’ve never set a transfer PIN, open <span class="code-chip">*321#</span> → Airtime Share → Change PIN.</li>
        <li>After sending, return here and click “I have sent”.</li>
      </ol>

      <div class="mt-2 small-muted">
        Example (quick USSD): ${unifiedQuick}<br>
        That means “send ₦${exampleAmt} airtime to ${rec} with PIN ${examplePin}”.
      </div>
    `;
  }

  // Copy recipient
  copyRecipient?.addEventListener('click', async () => {
    await Atlas.copy(recipientLine.textContent.trim());
  });
  copyRecipient2?.addEventListener('click', async () => {
    await Atlas.copy(reqRecTxt.textContent.trim());
  });

  // Helpers
  function showRequestBox(show) {
    reqBox.classList.toggle('d-none', !show);
    noRequest.classList.toggle('d-none', show);
  }

  // Create request
  createBtn.addEventListener('click', async () => {
    const amt = Number(amountEl.value || 0);
    const sender = fmt11(senderEl.value);
    const isActive = activeNets.has(currentNet) && !!recipients[currentNet];

    if (!isActive) { Atlas.toast(`${currentNet} is not active at the moment.`); return; }
    if (!sender || sender.length !== 11) { Atlas.toast('Enter a valid 11-digit Sender Phone'); return; }
    if (!amt || amt < 50) { Atlas.toast('Minimum amount is ₦50'); return; }

    if(!await Atlas.confirm(`Network: ${currentNet}\nSender: ${sender}\nRecipient: ${recipients[currentNet]}\nAirtime: ${ngn(amt)}\n${payoutLine.textContent}\nOnly transfer after the request has been created.`, 'Review airtime sale'))return;
    createBtn.disabled = true;
    const old = createBtn.innerHTML;
    createBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Creating...';

    try {
      const r = await fetch('/api/airtime-cash/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ network: currentNet, quoted_rate:discounts[currentNet],amount: amt, sender_phone: sender })
      });
      const j = await r.json();
      if (!r.ok || !j.success) { Atlas.toast(j.msg || 'Create failed'); return; }

      currentReqId = j.request_id;
      localStorage.setItem('aircash_request_id', currentReqId);

      reqIdTxt.textContent = j.request_id;
      reqNetTxt.textContent = j.network;
      reqAmtTxt.textContent = ngn(j.expected_amount);
      reqPayoutTxt.textContent = ngn(j.payout_amount);
      reqRecTxt.textContent = j.recipient_number;
      reqSenderTxt.textContent = sender;
      statusLine.textContent = 'awaiting_transfer';
      statusMsg.textContent = 'Transfer airtime now, then click “I have sent”.';
      showRequestBox(true);
      document.getElementById('reqBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      Atlas.toast('Server error. Try again.');
    } finally {
      createBtn.disabled = false;
      createBtn.innerHTML = old;
    }
  });

  // Reset
  resetBtn.addEventListener('click', () => {
    localStorage.removeItem('aircash_request_id');
    currentReqId = null;
    showRequestBox(false);
    amountEl.value = '';
    senderEl.value = '';
    updatePreview();
  });

  // I have sent
  iSentBtn.addEventListener('click', async () => {
    if (!currentReqId) return;
    iSentBtn.disabled = true;
    try {
      const r = await fetch('/api/airtime-cash/i-sent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ request_id: currentReqId })
      });
      const j = await r.json();
      if (!r.ok || !j.success) { Atlas.toast(j.msg || 'Update failed'); return; }
      statusLine.textContent = j.sale.status;
      statusMsg.textContent = 'Marked as sent. Waiting for SMS verification...';
      startPolling();
    } catch {
      Atlas.toast('Server error. Try again.');
    } finally {
      iSentBtn.disabled = false;
    }
  });

  // Refresh
  refreshBtn.addEventListener('click', startPolling);

  // Polling
  async function pollOnce() {
    if (!currentReqId) return;
    try {
      const r = await fetch('/api/airtime-cash/status?request_id=' + encodeURIComponent(currentReqId), { credentials: 'include' });
      const j = await r.json();
      if (!r.ok || !j.success) return;

      const s = j.sale.status;
      statusLine.textContent = s;
      statusMsg.textContent = j.sale.message || '';

      if (s === 'completed' || s === 'rejected') {
        clearInterval(pollTimer); pollTimer = null;
        localStorage.removeItem('aircash_request_id');
        if (s === 'completed') Atlas.toast('Credited successfully: ' + ngn(j.sale.payout_amount));
        else Atlas.toast('Rejected: ' + (j.sale.message || ''));
      }
    } catch {}
  }
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollOnce, 5000);
    pollOnce();
  }

  // Resume flow
  async function resumeIfNeeded() {
    const rid = localStorage.getItem('aircash_request_id');
    if (!rid) return;
    try {
      const r = await fetch('/api/airtime-cash/status?request_id=' + encodeURIComponent(rid), { credentials: 'include' });
      const j = await r.json();
      if (!r.ok || !j.success) return;

      currentReqId = rid;
      reqIdTxt.textContent = rid;
      reqNetTxt.textContent = j.sale.network;
      reqAmtTxt.textContent = ngn(j.sale.expected_amount);
      reqPayoutTxt.textContent = ngn(j.sale.payout_amount);
      reqRecTxt.textContent = j.sale.recipient_number;
      reqSenderTxt.textContent = j.sale.expected_sender;
      statusLine.textContent = j.sale.status;
      statusMsg.textContent = j.sale.message || '';
      showRequestBox(true);

      // Set UI to the sale's network if it’s active
      const existingCard = document.querySelector(`.net-card[data-net="${j.sale.network}"]`);
      if (existingCard && !existingCard.classList.contains('disabled')) {
        document.querySelectorAll('.net-card').forEach(n => n.classList.remove('active'));
        existingCard.classList.add('active');
        currentNet = j.sale.network;
        updatePreview();
        updateInstructions();
      }

      if (j.sale.status !== 'completed' && j.sale.status !== 'rejected') startPolling();
    } catch {}
  }
});
