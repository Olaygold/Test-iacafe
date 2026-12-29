/* One owner navigation for operational tools. Restricted staff use /admin/operations. */
(() => {
  const $ = (id) => document.getElementById(id),
    qs = (s, r = document) => r.querySelector(s),
    qsa = (s, r = document) => [...r.querySelectorAll(s)];
  const fetchJSON = async (url, options = {}) => {
    const res = await fetch(url, options);
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
  };
  const setActive = (path = location.pathname) => {
    for (const a of qsa('#workNav nav a')) {
      if (a.pathname === path.replace(/\.html$/, '')) {
        a.setAttribute('aria-current', 'page');
        a.scrollIntoView({ block: 'nearest' });
      } else a.removeAttribute('aria-current');
    }
  };
  async function loadMenu() {
    let mount = $('adminMenu');
    if (!mount) {
      mount = document.createElement('div');
      mount.id = 'adminMenu';
      document.body.prepend(mount);
    }
    try {
      const r = await fetch('/admin/assets/partials/menu.html');
      if (!r.ok) throw Error();
      mount.innerHTML = await r.text();
      const nav = $('workNav'),
        opener = $('workOpen'),
        close = $('workClose'),
        search = $('workFind');
      const mq = matchMedia('(max-width: 1000px)');
      function toggle(on) {
        mount.classList.toggle('expanded', on);
        opener.setAttribute('aria-expanded', on);
        nav.inert = mq.matches && !on;
        if (on) {
          nav.setAttribute('role', 'dialog');
          nav.setAttribute('aria-modal', 'true');
          nav.setAttribute('aria-label', 'Tools');
          search.focus();
        } else {
          nav.removeAttribute('role');
          nav.removeAttribute('aria-modal');
          if (mq.matches && nav.contains(document.activeElement)) opener.focus();
        }
      }
      opener.onclick = () => toggle(true);
      close.onclick = $('workShade').onclick = () => {
        toggle(false);
        opener.focus();
      };
      mq.onchange = () => toggle(false);
      toggle(false);
      nav.onkeydown = (e) => {
        if (!mq.matches) return;
        if (e.key === 'Escape') close.click();
        if (e.key === 'Tab') {
          const items = qsa('button,input,a[href]', nav).filter((a) => a.getClientRects().length);
          if (e.shiftKey && e.target === items[0]) {
            e.preventDefault();
            items.at(-1).focus();
          } else if (!e.shiftKey && e.target === items.at(-1)) {
            e.preventDefault();
            items[0].focus();
          }
        }
      };
      search.oninput = () => {
        for (const s of qsa('section', nav)) {
          for (const a of qsa('a', s))
            a.hidden = !a.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
          s.hidden = !s.querySelector('a:not([hidden])');
        }
      };
      setActive();
      return true;
    } catch {
      mount.replaceChildren(Atlas.link('← Operations', '/admin/operations', 'a-btn'));
      return false;
    }
  }
  window.Admin = { $, qs, qsa, fetchJSON, toast: Atlas.toast, setActive, loadMenu, ready: loadMenu() };
})();
