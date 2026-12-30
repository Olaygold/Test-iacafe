document.addEventListener('DOMContentLoaded', () => {
  // Money formatter
  function money(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Greeting + year
  (function greet() {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const el = document.getElementById('greetingText');
    if (el) el.textContent = greet + '!';
    const yearEl = document.getElementById('yearNow');
    if (yearEl) yearEl.textContent = new Date().getFullYear();
  })();

  // Load header + drawer user info
  async function loadHeader(useBoot=false) {
    try {
      const d = (useBoot && window.__BOOT_DATA__) || await (await fetch('/api/dashboard')).json();
      if (!d.success) throw new Error(d.msg || 'Failed to load');

      if(document.getElementById('userNameHeader'))document.getElementById('userNameHeader').textContent = d.user.full_name;
      const nameDrawer = document.getElementById('userNameDrawer');
      if (nameDrawer) nameDrawer.textContent = d.user.full_name;
      const emailDrawer = document.getElementById('userEmailDrawer');
      if (emailDrawer) emailDrawer.textContent = d.user.email;
      const uidDrawer = document.getElementById('userUIDDrawer');
      if (uidDrawer) uidDrawer.textContent = d.user.uid;

      const bal = money(d.user.balance);
      if(document.getElementById('walletHeader'))document.getElementById('walletHeader').textContent = bal;
      const balDrawer = document.getElementById('walletBalanceDrawer');
      if (balDrawer) balDrawer.textContent = bal;
    } catch (e) {
      if(document.getElementById('userNameHeader'))document.getElementById('userNameHeader').innerHTML = '<span class="text-danger">Error loading</span>';
      if(document.getElementById('walletHeader'))document.getElementById('walletHeader').innerHTML = '<span class="text-danger">--</span>';
    }
  }

  // Expose if needed elsewhere
  window.App = window.App || {};
  window.App.loadHeader = loadHeader;

  // Load offcanvas component and then populate header-dependent fields
  (async function loadOffcanvas() {
    const mount = document.getElementById('offcanvas-container');
    if (!mount) { loadHeader(true); return; }
    const src = mount.getAttribute('data-include');
    if (!src) { loadHeader(true); return; }
    try {
      const html = await (await fetch(src, { cache: 'no-cache' })).text();
      mount.innerHTML = html;

      // Copy UID handler
      const copyBtn = document.getElementById('copyUID');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          const uid = document.getElementById('userUIDDrawer')?.textContent?.trim();
          if (uid && uid !== '...') {
            try {
              await navigator.clipboard.writeText(uid);
              const old = copyBtn.className;
              copyBtn.className = 'bi bi-check text-success';
              setTimeout(() => (copyBtn.className = old), 1500);
            } catch {
              Atlas.toast('Failed to copy UID');
            }
          }
        });
      }

      // Sign out button
      const signOutBtn = document.getElementById('signOutBtn');
      if (signOutBtn) {
        signOutBtn.addEventListener('click', () => {
          window.location.href = '/logout';
        });
      }

      // After menu mounts, load header to fill drawer fields
      loadHeader(true);
    } catch (e) {
      console.error('Failed to load menu component', e);
      // Still try to fill header
      loadHeader(true);
    }
  })();
});
