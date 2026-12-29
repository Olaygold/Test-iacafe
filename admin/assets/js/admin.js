/* IA-Café Admin – Core JS
   - Injects universal menu partial
   - Theme toggle (dark/light)
   - Mobile menu open/close
   - Active link highlight
   - Helpers: $, qs, toast, fetchJSON
*/

(() => {
  const Admin = {};
  const THEME_KEY = 'theme';

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(10px)'; }, 1400);
    setTimeout(() => el.remove(), 1800);
  }

  async function fetchJSON(url, options = {}) {
    const res = await fetch(url, options);
    let data = null;
    try { data = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, data };
  }

  // ---------- Theme ----------
  function getTheme() {
    return localStorage.getItem(THEME_KEY) || 'light';
  }
  function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    const label = theme === 'dark' ? 'Dark' : 'Light';
    const t1 = $('themeBtn');
    const t2 = $('themeBtn2');
    if (t1) t1.textContent = label;
    if (t2) t2.textContent = label;
  }
  function toggleTheme() {
    setTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }
  function bindThemeButtons() {
    const t1 = $('themeBtn');
    const t2 = $('themeBtn2');
    if (t1 && !t1.dataset.bound) { t1.addEventListener('click', toggleTheme); t1.dataset.bound = '1'; }
    if (t2 && !t2.dataset.bound) { t2.addEventListener('click', toggleTheme); t2.dataset.bound = '1'; }
  }

// ---------- Mobile menu ----------
function bindMobileMenu() {
  const mobileMenu = $('mobileMenu');
  const openBtn = $('openMenu');
  const closeBtn = $('closeMenu') || (mobileMenu ? mobileMenu.querySelector('[data-close]') : null);

  const open = () => {
    if (!mobileMenu) return;
    mobileMenu.classList.add('show');
    mobileMenu.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  };
  const close = () => {
    if (!mobileMenu) return;
    mobileMenu.classList.remove('show');
    mobileMenu.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
  };

  if (openBtn && !openBtn.dataset.bound) {
    openBtn.addEventListener('click', open);
    openBtn.dataset.bound = '1';
  }
  if (closeBtn && !closeBtn.dataset.bound) {
    closeBtn.addEventListener('click', close);
    closeBtn.dataset.bound = '1';
  }
  if (mobileMenu && !mobileMenu.dataset.bound) {
    // Click outside to close
    mobileMenu.addEventListener('click', (e) => {
      if (e.target === mobileMenu) close();
    });
    // Esc to close
    mobileMenu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
    // Clicking any link closes menu
    mobileMenu.querySelectorAll('a').forEach(a => {
      a.addEventListener('click', () => setTimeout(close, 0));
    });
    mobileMenu.dataset.bound = '1';
  }
}

// ---------- Active link (mobile-only) ----------
function setActiveNav(path = location.pathname) {
  const links = qsa('#mobileMenu a');
  links.forEach(a => a.classList.remove('active'));

  const cleanPath = path.replace(/[?#].*$/, '');
  let target = Array.from(links).find(a => (a.getAttribute('href') || '') === path)
            || Array.from(links).find(a => (a.getAttribute('href') || '') === cleanPath);

  if (!target) {
    const byPrefix = Array.from(links)
      .filter(a => cleanPath.startsWith(a.getAttribute('href') || ''))
      .sort((a, b) => (b.getAttribute('href') || '').length - (a.getAttribute('href') || '').length);
    target = byPrefix[0];
  }

  if (target) {
    target.classList.add('active');
    const details = target.closest('details.dd');
    if (details) details.open = true;
  }
}

// ---------- Menu injection (mobile-only) ----------
async function loadMenu() {
  // Ensure container exists
  let container = $('adminMenu');
  if (!container) {
    container = document.createElement('div');
    container.id = 'adminMenu';
    document.body.prepend(container);
  }

  try {
    const res = await fetch('/admin/assets/partials/menu.html', { cache: 'no-store' });
    const html = await res.text();
    container.innerHTML = html;

    // Remove any desktop/stationary navigation — keep only the mobile slide-out
    container.querySelectorAll('header.nav, .sidebar, .desktopNav').forEach(n => n.remove());

    // Ensure we have a hamburger open button on every page
    if (!$('openMenu')) {
      const topLeft = document.querySelector('.topbar .top-left') || document.querySelector('.topbar');
      if (topLeft) {
        const btn = document.createElement('button');
        btn.id = 'openMenu';
        btn.className = 'btn ghost only-icon';
        btn.setAttribute('aria-label', 'Open menu');
        btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
        topLeft.prepend(btn);
      }
    }

    // Ensure mobile menu has a close button
    const mobileMenu = $('mobileMenu');
    if (mobileMenu && !mobileMenu.querySelector('#closeMenu')) {
      const close = document.createElement('button');
      close.id = 'closeMenu';
      close.className = 'close';
      close.setAttribute('aria-label', 'Close menu');
      close.innerHTML = '&times;';
      mobileMenu.prepend(close);
    }

    // Optional safety class if you want to enforce mobile-only styles via CSS
    document.documentElement.classList.add('mobileMenuOnly');

    // Bind common UI
    setTheme(getTheme());
    bindThemeButtons();
    bindMobileMenu();
    setActiveNav();

    return true;
  } catch (e) {
    console.error('Menu load failed:', e);
    return false;
  }
}
  // Public API
  Admin.$ = $;
  Admin.qs = qs;
  Admin.qsa = qsa;
  Admin.toast = toast;
  Admin.fetchJSON = fetchJSON;

  Admin.getTheme = getTheme;
  Admin.setTheme = setTheme;
  Admin.bindThemeButtons = bindThemeButtons;

  Admin.setActive = setActiveNav;
  Admin.loadMenu = loadMenu;

  // Ready promise (menu + theme)
  Admin.ready = (async () => {
    setTheme(getTheme());
    await loadMenu();
    return true;
  })();

  // Attach to window
  window.Admin = Admin;

  // Auto-init on DOM ready (in case Admin.ready awaited elsewhere)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      setTheme(getTheme());
      // If someone removed auto, ensure menu exists
      if (!$('adminMenu')) loadMenu();
    });
  } else {
    setTheme(getTheme());
    if (!$('adminMenu')) loadMenu();
  }
})();
