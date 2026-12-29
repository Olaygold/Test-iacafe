// file: /admin/assets/js/pages/spin-chance.js
document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);
  const toastEl = $('toast');
  const toast = (m) => { toastEl.textContent = m; toastEl.classList.remove('hidden'); setTimeout(()=>toastEl.classList.add('hidden'), 2200); };

  const resBody = $('resBody');
  const qEl = $('q');

  let selected = null; // { uid, ... }

  async function search() {
    const q = (qEl.value || '').trim();
    if (!q) { resBody.innerHTML = `<tr><td colspan="6" class="small muted">Enter search text</td></tr>`; return; }
    resBody.innerHTML = `<tr><td colspan="6" class="small muted">Searching…</td></tr>`;
    try {
      const r = await fetch(`/api/admin/spin/search?q=${encodeURIComponent(q)}`, { credentials: 'include' });
      if (r.status === 401) return location.assign('/admin');
      const d = await r.json();
      const items = d.items || [];
      if (!items.length) {
        resBody.innerHTML = `<tr><td colspan="6" class="small muted">No users found</td></tr>`;
        return;
      }
      resBody.innerHTML = items.map(u => `
        <tr data-uid="${u.uid}">
          <td><code>${u.uid}</code></td>
          <td>${u.full_name || ''}</td>
          <td>${u.email || ''}</td>
          <td>${u.phone || ''}</td>
          <td>${u.spin_chance ?? 0}</td>
          <td><button class="btn" data-manage="${u.uid}">Manage</button></td>
        </tr>
      `).join('');

      resBody.querySelectorAll('[data-manage]').forEach(btn => {
        btn.addEventListener('click', () => {
          const uid = btn.getAttribute('data-manage');
          loadUser(uid);
        });
      });
    } catch (e) {
      resBody.innerHTML = `<tr><td colspan="6" class="small muted">Search failed</td></tr>`;
    }
  }

  async function loadUser(uid) {
    try {
      const r = await fetch(`/api/admin/spin/user/${encodeURIComponent(uid)}`, { credentials: 'include' });
      if (r.status === 401) return location.assign('/admin');
      const d = await r.json();
      if (!d.success) { toast(d.msg || 'User not found'); return; }
      selected = d.user;
      $('selInfo').innerHTML = `
        <div>
          <div><b>${selected.full_name || ''}</b></div>
          <div class="small muted">
            UID: <code>${selected.uid}</code> • Email: ${selected.email || 'N/A'} • Phone: ${selected.phone || 'N/A'}
          </div>
        </div>
      `;
      $('curUser').textContent = selected.uid;
      $('curSpin').textContent = selected.spin_chance ?? 0;
      $('actions').style.display = '';
    } catch (e) {
      toast('Failed to load user');
    }
  }

  async function applyDelta(delta) {
    if (!selected?.uid) return toast('No user selected');
    const reason = $('reason').value.trim();
    try {
      const r = await fetch('/api/admin/spin/update', {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        credentials: 'include',
        body: JSON.stringify({ uid: selected.uid, delta, reason })
      });
      const d = await r.json();
      if (!d.success) return toast(d.msg || 'Update failed');
      $('curSpin').textContent = d.now;
      selected.spin_chance = d.now;
      toast(`Spin updated: ${d.old} → ${d.now}`);
    } catch (e) {
      toast('Server error');
    }
  }

  async function setExact() {
    if (!selected?.uid) return toast('No user selected');
    const val = Number($('setVal').value || 0);
    if (!Number.isFinite(val) || val < 0) return toast('Enter a valid non-negative number');
    const reason = $('reason').value.trim();
    try {
      const r = await fetch('/api/admin/spin/update', {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        credentials: 'include',
        body: JSON.stringify({ uid: selected.uid, setTo: Math.trunc(val), reason })
      });
      const d = await r.json();
      if (!d.success) return toast(d.msg || 'Update failed');
      $('curSpin').textContent = d.now;
      selected.spin_chance = d.now;
      toast(`Spin set: ${d.old} → ${d.now}`);
    } catch (e) {
      toast('Server error');
    }
  }

  // Events
  $('btnSearch')?.addEventListener('click', search);
  qEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  $('btnReloadUser')?.addEventListener('click', () => { if (selected?.uid) loadUser(selected.uid); });

  // Quick delta buttons
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-delta]');
    if (!t) return;
    const raw = t.getAttribute('data-delta');
    const delta = Number(raw);
    if (!Number.isFinite(delta)) return;
    applyDelta(delta);
  });

  $('btnSet')?.addEventListener('click', setExact);
});
