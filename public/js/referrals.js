
// /js/referrals.js
document.addEventListener('DOMContentLoaded', () => {
  Common.loadOffcanvas().then(Common.loadDashboardPieces);
  hookModalPop();
  bindActions();
  loadReferrals();
});

const $  = (s, r = document) => r.querySelector(s);
const fmt = n => '₦' + Number(n || 0).toLocaleString();

let showClaimOnly = false;
let currentClaimId = null;

function hookModalPop() {
  document.querySelectorAll('.modal').forEach(m => {
    m.addEventListener('shown.bs.modal', () => {
      const card = m.querySelector('.modal-card');
      if (card) {
        card.classList.add('animate-pop');
        setTimeout(() => card.classList.remove('animate-pop'), 500);
      }
    });
  });
}

function setLoading(btn, state, text = 'Processing...') {
  if (!btn) return;
  if (state) {
    btn.dataset.old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
  } else {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.old || btn.innerHTML;
    delete btn.dataset.old;
  }
}

function bindActions() {
  $('#btnCopy')?.addEventListener('click', async () => {
    const input = $('#refLink');
    if (!input || !input.value) return;
    try { await navigator.clipboard.writeText(input.value); Common.toast('Referral link copied', 'success'); }
    catch { Common.toast('Copy failed. Long-press and copy.', 'error'); }
  });

  $('#btnToggleClaimable')?.addEventListener('click', () => {
    showClaimOnly = !showClaimOnly;
    $('#btnToggleClaimable').textContent = showClaimOnly ? 'Show All' : 'Show Claimable Only';
    loadReferrals();
  });

  $('#btnWithdraw')?.addEventListener('click', () => {
    const balText = $('#referralBalance')?.textContent || '₦0';
    $('#withdrawNote').textContent = `You can withdraw ${balText} to your wallet on Sundays after 6PM.`;
    new bootstrap.Modal($('#modalWithdraw')).show();
  });

  $('#btnConfirmWithdraw')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    setLoading(btn, true, 'Withdrawing...');
    try {
      const res = await fetch('/api/referrals/withdraw', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        Common.toast(data.msg || 'Withdrawal successful', 'success');
        Common.confettiBurst();
        bootstrap.Modal.getInstance($('#modalWithdraw'))?.hide();
        await loadReferrals();
        Common.loadDashboardPieces();
      } else {
        Common.toast(data.msg || 'Withdrawal failed', 'error');
      }
    } catch {
      Common.toast('Network error. Try again.', 'error');
    } finally {
      setLoading(btn, false);
    }
  });

  $('#btnConfirmClaim')?.addEventListener('click', doClaim);

  $('#refTable')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-claim-id]');
    if (!btn) return;
    const id = btn.getAttribute('data-claim-id');
    const name = btn.getAttribute('data-claim-name') || 'this referral';
    currentClaimId = id;
    $('#confirmTitle').textContent = 'Confirm Claim';
    $('#confirmText').textContent = `Claim ₦55 bonus for ${full_name}?`;
    new bootstrap.Modal($('#modalConfirm')).show();
  });
}

async function loadReferrals() {
  try {
    const refLink = $('#refLink');
    if (refLink) refLink.placeholder = 'Generating your link...';

    const linkRes = await fetch('/api/referrals/link');
    const linkData = await linkRes.json();
    if (refLink) {
      if (linkData?.success && linkData.link) {
        refLink.value = linkData.link;
      } else {
        refLink.value = '';
        refLink.placeholder = 'Could not generate link. Refresh.';
      }
    }

    const res = await fetch('/api/referrals/my');
    const data = await res.json();

    $('#referralBalance').textContent = fmt(data?.referral_balance || 0);

    let refs = Array.isArray(data?.referrals) ? data.referrals.slice() : [];
    refs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    $('#totalReferred').textContent  = refs.length;
    $('#qualifiedCount').textContent = refs.filter(r => r.has_qualified).length;
    $('#claimableCount').textContent = refs.filter(r => r.has_qualified && !r.bonus_claimed).length;

    if (showClaimOnly) refs = refs.filter(r => r.has_qualified && !r.bonus_claimed);

    const tbody = $('#refTable');
    if (!tbody) return;
    if (!refs.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted">No referrals yet</td></tr>`;
      return;
    }

    tbody.innerHTML = refs.map(r => {
      const canClaim = r.has_qualified && !r.bonus_claimed;
      const status = r.has_qualified ? (r.bonus_claimed ? 'Claimed' : 'Qualified') : 'Not yet';
      const name = (r.full_name || 'Pending').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      const phone = (r.phone || '-').replace(/</g,'&lt;').replace(/>/g,'&gt;');

      return `
        <tr>
          <td>${name}</td>
          <td>${phone}</td>
          <td>${status}</td>
          <td>
            <button class="btn btn-sm btn-warning"
                    ${canClaim ? '' : 'disabled'}
                    data-claim-id="${r.id}"
                    data-claim-name="${name}">
              Claim ₦200
            </button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (e) {
    console.error(e);
    const tbody = $('#refTable');
    if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="text-danger text-center">Failed to load referrals</td></tr>`;
    Common.toast('Network error. Try again.', 'error');
  }
}

async function doClaim() {
  if (!currentClaimId) return;
  const btn = $('#btnConfirmClaim');
  setLoading(btn, true, 'Claiming...');
  try {
    const res = await fetch('/api/referrals/claim/' + currentClaimId, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      Common.toast(data.msg || 'Bonus claimed', 'success');
      Common.confettiBurst();
      bootstrap.Modal.getInstance($('#modalConfirm'))?.hide();
      await loadReferrals();
    } else {
      Common.toast(data.msg || 'Claim failed', 'error');
    }
  } catch {
    Common.toast('Network error. Try again.', 'error');
  } finally {
    setLoading(btn, false);
    currentClaimId = null;
  }
}
