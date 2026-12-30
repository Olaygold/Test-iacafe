// Feature search and categories — retain the complete copy from the original file.
(() => {
  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  function filterByText(q) {
    const term = q.trim().toLowerCase();
    $$('.feature').forEach(card => {
      const hay = (card.dataset.keywords || '') + ' ' + card.textContent;
      card.classList.toggle('hidden', term && !hay.toLowerCase().includes(term));
    });
  }

  function filterByCategory(cat) {
    $$('.feature').forEach(card => {
      if (cat === 'all') {
        card.classList.remove('hidden');
      } else {
        card.classList.toggle('hidden', card.dataset.cat !== cat);
      }
    });
  }

  function bindEvents() {
    // Search filter
    const s = $('#featureSearch');
    if (s) s.addEventListener('input', e => filterByText(e.target.value));

    // Chip filters
    $$('.type-chips .chip').forEach(chip => {
      chip.addEventListener('click', () => {
        $$('.type-chips .chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        filterByCategory(chip.dataset.filter || 'all');
      });
    });

    // “Soon” items -> show toast instead of navigating
    $('#featuresGrid')?.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-soon="true"]');
      if (!a) return;
      e.preventDefault();
      if (window.CafeUI) CafeUI.notify('This service is not available yet.');
      else {
        const t = $('#toast');
        if (t) { t.textContent = 'Coming soon ✨'; t.classList.remove('hidden'); setTimeout(()=>t.classList.add('hidden'), 2000); }
      }
    });
  }

  async function includeOffcanvas() {
    // Load offcanvas into #offcanvas-container if empty
    const slot = $('#offcanvas-container');
    const url  = slot?.getAttribute('data-include');
    if (!slot || !url || slot.innerHTML.trim()) return;
    try {
      const resp = await fetch(url, { cache: 'no-cache' });
      slot.innerHTML = await resp.text();
    } catch (e) { console.warn('Offcanvas load failed:', e); }
  }

  function init() {
    window.Common?.greet?.();
    window.Common?.loadDashboardPieces?.();
    includeOffcanvas();
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
