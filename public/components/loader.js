/**
 * IA Café — Component Loader
 * Drop this script on ANY page and it auto-injects
 * navbar, header (if needed), and support FAB.
 */
(function () {
  'use strict';

  // ── Config ──
  const components = [
    { id: 'navbar-slot',  url: '/components/navbar.html' },
    { id: 'header-slot',  url: '/components/header.html' },
    { id: 'fab-slot',     url: '/components/fab.html' },
    { id: 'offcanvas-container', url: '/components/offcanvas.html' }
  ];

  // ── Load each component ──
  components.forEach(function (comp) {
    const slot = document.getElementById(comp.id);
    if (!slot) return; // skip if page doesn't have this slot

    fetch(comp.url)
      .then(function (res) {
        if (!res.ok) throw new Error('Failed to load ' + comp.url);
        return res.text();
      })
      .then(function (html) {
        slot.innerHTML = html;

        // Auto-highlight active nav item
        if (comp.id === 'navbar-slot') {
          activateNavItem();
        }

        // Set page title from data attribute
        if (comp.id === 'header-slot') {
          setPageTitle();
        }
      })
      .catch(function (err) {
        console.warn('[IACafe Loader]', err.message);
      });
  });

  // ── Highlight current nav item ──
  function activateNavItem() {
    const path = window.location.pathname.replace(/\/$/, '') || '/dashboard';
    const items = document.querySelectorAll('#mainNav .nav-item');

    items.forEach(function (item) {
      item.classList.remove('active');
      const href = item.getAttribute('href').replace(/\/$/, '');

      if (path === href || path.startsWith(href + '/')) {
        item.classList.add('active');
      }
    });
  }

  // ── Set page title from body data attribute ──
  function setPageTitle() {
    const title = document.body.getAttribute('data-page-title');
    const el = document.getElementById('pageTitle');
    if (title && el) {
      el.textContent = title;
    }
  }
})();
