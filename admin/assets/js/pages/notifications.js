// file: /admin/assets/js/pages/notifications.js
document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);
  const toastEl = $('toast');
  const toast = (m, ms = 2200) => { toastEl.textContent = m; toastEl.classList.remove('hidden'); setTimeout(() => toastEl.classList.add('hidden'), ms); };
  const show = (el, flag) => el && (el.classList[flag ? 'remove' : 'add']('hidden'));
  const toISO = (v) => { if (!v) return null; const d = new Date(v); return isNaN(d) ? null : d.toISOString(); };
  const fmtN = (n) => '₦' + Number(n || 0).toLocaleString();

  // Selected UIDs store
  const sel = new Set();
  function renderSelected() {
    const wrap = $('uSelected');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!sel.size) {
      const d = document.createElement('div');
      d.className = 'small muted'; d.textContent = 'No UIDs selected';
      wrap.appendChild(d);
      return;
    }
    sel.forEach(uid => {
      const chip = document.createElement('div');
      chip.className = 'badge ok';
      chip.style.cursor = 'pointer';
      chip.title = 'Click to remove';
      chip.textContent = uid + ' ✕';
      chip.addEventListener('click', () => { sel.delete(uid); renderSelected(); });
      wrap.appendChild(chip);
    });
  }
  $('uClearSel')?.addEventListener('click', () => { sel.clear(); renderSelected(); });

  // Search users
  async function searchUsers() {
    const q = $('uSearch').value.trim();
    const body = $('uResults');
    if (!q || q.length < 2) {
      body.innerHTML = `<tr><td colspan="6" class="small muted">Enter at least 2 characters</td></tr>`;
      return;
    }
    body.innerHTML = `<tr><td colspan="6" class="small muted">Searching…</td></tr>`;
    try {
      const r = await fetch(`/api/admin/notify/search-users?q=${encodeURIComponent(q)}`, { credentials: 'include' });
      if (r.status === 401) return location.assign('/admin');
      const d = await r.json();
      const items = d.items || [];
      if (!items.length) {
        body.innerHTML = `<tr><td colspan="6" class="small muted">No users found</td></tr>`;
        return;
      }
      body.innerHTML = items.map(u => `
        <tr>
          <td><code>${u.uid}</code></td>
          <td>${u.full_name || ''}</td>
          <td>${u.email || ''}</td>
          <td>${u.phone || ''}</td>
          <td>${fmtN(u.balance)}</td>
          <td><button class="btn" data-add="${u.uid}">Add</button></td>
        </tr>
      `).join('');
      body.querySelectorAll('[data-add]').forEach(btn => {
        btn.addEventListener('click', () => {
          const uid = btn.getAttribute('data-add');
          sel.add(uid);
          renderSelected();
        });
      });
    } catch {
      body.innerHTML = `<tr><td colspan="6" class="small muted">Search failed</td></tr>`;
    }
  }
  $('uSearchBtn')?.addEventListener('click', searchUsers);
  $('uSearch')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') searchUsers(); });

  // Notifications visibility logic
  const n_expMode = $('n_expMode');
  const n_expAbsoluteWrap = $('n_expAbsoluteWrap');
  const n_expDurationWrap = $('n_expDurationWrap');
  const n_targetMode = $('n_targetMode');
  const n_segmentWrap = $('n_segmentWrap');
  const n_segment = $('n_segment');
  const n_segOpt_low_balance = $('n_segOpt_low_balance');
  function refreshNotifUI() {
    show(n_expAbsoluteWrap, n_expMode.value === 'absolute');
    show(n_expDurationWrap, n_expMode.value === 'duration');
    show(n_segmentWrap, n_targetMode.value === 'segment');
    show(n_segOpt_low_balance, n_segment.value === 'low_balance');
  }
  n_expMode?.addEventListener('change', refreshNotifUI);
  n_targetMode?.addEventListener('change', refreshNotifUI);
  n_segment?.addEventListener('change', refreshNotifUI);
  refreshNotifUI();

  // Announcements visibility logic
  const a_expMode = $('a_expMode');
  const a_expAbsoluteWrap = $('a_expAbsoluteWrap');
  const a_expDurationWrap = $('a_expDurationWrap');
  const a_audience = $('a_audience');
  const a_segmentWrap = $('a_segmentWrap');
  const a_segment = $('a_segment');
  const a_segOpt_low_balance = $('a_segOpt_low_balance');
  function refreshAnnUI() {
    show(a_expAbsoluteWrap, a_expMode.value === 'absolute');
    show(a_expDurationWrap, a_expMode.value === 'duration');
    show(a_segmentWrap, a_audience.value === 'segment');
    show(a_segOpt_low_balance, a_segment.value === 'low_balance');
  }
  a_expMode?.addEventListener('change', refreshAnnUI);
  a_audience?.addEventListener('change', refreshAnnUI);
  a_segment?.addEventListener('change', refreshAnnUI);
  refreshAnnUI();

  // Send Notification
  $('nForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      title: $('n_title').value.trim(),
      body: $('n_body').value || '',
      type: $('n_type').value || 'info',
      priority: Number($('n_priority').value || 0),
      target: { mode: 'all' }
    };
    if (!payload.title) return toast('Title required');

    // expiry
    if (n_expMode.value === 'absolute') {
      const iso = toISO($('n_expiresAt').value); if (iso) payload.expiresAt = iso;
    } else if (n_expMode.value === 'duration') {
      const days = Number($('n_d_days').value || 0);
      const hours = Number($('n_d_hours').value || 0);
      const minutes = Number($('n_d_minutes').value || 0);
      if (days || hours || minutes) payload.duration = { days, hours, minutes };
    }

    // target
    if (n_targetMode.value === 'uids') {
      const uids = Array.from(sel);
      if (!uids.length) return toast('Add at least one UID');
      payload.target = { mode: 'uids', uids };
    } else if (n_targetMode.value === 'segment') {
      const seg = n_segment.value;
      const options = {};
      if (seg === 'low_balance') {
        const lt = Number($('n_balanceLT').value || 0);
        if (lt > 0) options.balanceLT = lt;
      }
      payload.target = { mode: 'segment', segment: seg, options };
    }

    const btn = $('n_send'); const old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Sending…';
    $('n_result').textContent = '';

    try {
      const r = await fetch('/api/admin/notify/notifications', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify(payload)
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.success === false) return toast(d.msg || 'Failed to send');
      $('n_result').textContent = `Inserted: ${d.inserted ?? '—'} • Targeted: ${d.targeted ?? 'all'}`;
      toast('Notification sent');
    } catch { toast('Server error'); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Publish Announcement
  $('aForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      message: $('a_message').value.trim(),
      priority: Number($('a_priority').value || 0),
      audience: 'all'
    };
    if (!payload.message) return toast('Message required');

    const startsAt = toISO($('a_startsAt').value);
    if (startsAt) payload.startsAt = startsAt;

    if (a_expMode.value === 'absolute') {
      const iso = toISO($('a_expiresAt').value); if (iso) payload.expiresAt = iso;
    } else if (a_expMode.value === 'duration') {
      const days = Number($('a_d_days').value || 0);
      const hours = Number($('a_d_hours').value || 0);
      const minutes = Number($('a_d_minutes').value || 0);
      if (days || hours || minutes) payload.duration = { days, hours, minutes };
    }

    if (a_audience.value === 'uids') {
      const uids = Array.from(sel);
      if (!uids.length) return toast('Add at least one UID');
      payload.audience = 'uids'; payload.uids = uids;
    } else if (a_audience.value === 'segment') {
      payload.audience = 'segment';
      const seg = a_segment.value; payload.segment = seg;
      if (seg === 'low_balance') {
        const lt = Number($('a_balanceLT').value || 0);
        if (lt > 0) payload.options = { balanceLT: lt };
      }
    }

    const btn = $('a_send'); const old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Publishing…';
    $('a_result').textContent = '';

    try {
      const r = await fetch('/api/admin/notify/announcements', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify(payload)
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.success === false) return toast(d.msg || 'Failed to publish');
      $('a_result').textContent = `Announcement ID: ${d.id}`;
      toast('Announcement published');
      loadAnnouncements();
    } catch { toast('Server error'); }
    finally { btn.disabled = false; btn.textContent = old; }
  });

  // Announcements list
  async function loadAnnouncements() {
    const body = $('annListBody');
    body.innerHTML = `<tr><td colspan="9" class="small muted">Loading…</td></tr>`;
    try {
      const r = await fetch('/api/admin/notify/announcements', { credentials: 'include' });
      const d = await r.json().catch(() => ({}));
      const items = d.items || [];
      if (!items.length) { body.innerHTML = `<tr><td colspan="9" class="small muted">No announcements</td></tr>`; return; }
      body.innerHTML = items.map(x => {
        const activeBadge = x.active ? `<span class="badge ok">Active</span>` : `<span class="badge warn">Inactive</span>`;
        return `
          <tr data-id="${x.id}">
            <td>${x.id}</td>
            <td>${activeBadge}</td>
            <td class="small">${escapeHtml(x.message || '')}</td>
            <td class="small">${x.audience || 'all'}</td>
            <td>${x.priority ?? 0}</td>
            <td class="small">${x.starts_at ? new Date(x.starts_at).toLocaleString() : '—'}</td>
            <td class="small">${x.expires_at ? new Date(x.expires_at).toLocaleString() : '—'}</td>
            <td class="small">${x.created_at ? new Date(x.created_at).toLocaleString() : '—'}</td>
            <td class="row">
              <button class="btn" data-act="deact" ${x.active ? '' : 'disabled'}>Deactivate</button>
              <button class="btn ghost" data-act="del">Delete</button>
            </td>
          </tr>
        `;
      }).join('');

      body.querySelectorAll('tr').forEach(tr => {
        const id = tr.getAttribute('data-id');
        tr.querySelectorAll('[data-act]').forEach(btn => {
          btn.addEventListener('click', async () => {
            const act = btn.getAttribute('data-act');
            if (act === 'deact') {
              btn.disabled = true;
              try {
                const r = await fetch(`/api/admin/notify/announcements/${id}/deactivate`, { method: 'POST', credentials: 'include' });
                if (!r.ok) return toast('Deactivate failed');
                toast('Deactivated'); loadAnnouncements();
              } catch { toast('Server error'); }
            } else if (act === 'del') {
              if (!await CafeUI.confirm('Delete this announcement?')) return;
              btn.disabled = true;
              try {
                const r = await fetch(`/api/admin/notify/announcements/${id}`, { method: 'DELETE', credentials: 'include' });
                if (!r.ok) return toast('Delete failed');
                toast('Deleted'); loadAnnouncements();
              } catch { toast('Server error'); }
            }
          });
        });
      });
    } catch {
      body.innerHTML = `<tr><td colspan="9" class="small muted">Failed to load</td></tr>`;
    }
  }

  function escapeHtml(s) { return String(s || '').replace(/[&<>"']/g, (m) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }

  $('annReloadBtn')?.addEventListener('click', loadAnnouncements);
  renderSelected();
  loadAnnouncements();
});
