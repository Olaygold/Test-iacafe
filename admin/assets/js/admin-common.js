// admin/assets/js/admin-common.js
(function () {
  const root = document.documentElement;

  function setTheme(t) {
    root.setAttribute('data-theme', t);
    localStorage.setItem('theme', t);
    const label = t === 'dark' ? 'Dark' : 'Light';
    const b1 = document.getElementById('themeBtn');
    const b2 = document.getElementById('themeBtn2');
    if (b1) b1.textContent = label;
    if (b2) b2.textContent = label;
  }

  function initTheme() {
    const saved = localStorage.getItem('theme') || 'dark';
    setTheme(saved);
  }

  function bindThemeButtons() {
    const toggle = () => setTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    const b1 = document.getElementById('themeBtn');
    const b2 = document.getElementById('themeBtn2');
    if (b1) b1.addEventListener('click', toggle);
    if (b2) b2.addEventListener('click', toggle);
  }

  function bindMobileMenu() {
    const mobile = document.getElementById('mobileMenu');
    const openBtn = document.getElementById('openMenu');
    const closeBtn = document.getElementById('closeMenu');
    if (openBtn && mobile) openBtn.onclick = () => { mobile.classList.add('show'); mobile.setAttribute('aria-hidden','false'); };
    if (closeBtn && mobile) closeBtn.onclick = () => { mobile.classList.remove('show'); mobile.setAttribute('aria-hidden','true'); };
    if (mobile) {
      mobile.addEventListener('click', (e) => {
        if (e.target === mobile) { mobile.classList.remove('show'); mobile.setAttribute('aria-hidden','true'); }
      });
    }
  }

  function highlightActive() {
    const current = location.pathname.replace(/\/+$/, '');
    const links = document.querySelectorAll('header.nav a[href], .mobileMenu a[href]');
    links.forEach(a => {
      const href = a.getAttribute('href').replace(/\/+$/, '');
      if (href === current) {
        a.classList.add('active');
        const details = a.closest('details.dd');
        if (details) details.setAttribute('open', '');
      }
    });
  }

  async function injectNav() {
    const mount = document.getElementById('admin-nav-mount');
    if (!mount) return;
    const res = await fetch('/admin/partials/nav.html', { credentials: 'include' });
    if (!res.ok) return; // likely 401 -> admin not logged
    const html = await res.text();
    // Replace the placeholder with the nav HTML
    mount.outerHTML = html;
  }

  // Simple toast (global)
  window.toast = function (msg = 'Done') {
    const el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = `
      position: fixed; right: 16px; bottom: 16px; z-index: 150;
      background: linear-gradient(90deg, rgba(34,211,238,.2), rgba(124,58,237,.2));
      color: white; border: 1px solid rgba(124,58,237,.4); padding: 10px 14px; border-radius: 10px;
      box-shadow: 0 10px 30px rgba(0,0,0,.35); font-weight: 800; transition: all .3s ease;
    `;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(10px)'; }, 1400);
    setTimeout(() => el.remove(), 1800);
  };

  // Boot
  document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    await injectNav();
    bindThemeButtons();
    bindMobileMenu();
    highlightActive();
  });
})();
