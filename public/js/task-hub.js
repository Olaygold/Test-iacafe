// /js/task-hub.js
document.addEventListener('DOMContentLoaded', async () => {
  // Init shared bits
  Common.greet();
  await Common.loadOffcanvas();
  await Common.loadDashboardPieces();

  // Elements
  const $ = (s, r = document) => r.querySelector(s);
  const cardsBox = $('#cards');
  const searchInput = $('#searchInput');

  // Task data
  const TASK_CARDS = [
    {title:'Invite friends',description:'Find your personal link and check referral progress.',link_url:'/refer'},
    {title:'Spin rewards',description:'Review available chances and the cost of a spin.',link_url:'/spin'}
  ];
  // Helpers
  const fmtDT = v => {
    if (!v) return '';
    const dt = new Date(v);
    return isNaN(dt.getTime()) ? '' : dt.toLocaleString();
  };
  const isExternal = url => /^https?:\/\//i.test(url);

  const cardHTML = item => {
    const s = fmtDT(item.start_date);
    const e = fmtDT(item.end_date);
    return `
      <div class="card p-3 h-100">
        <div class="d-flex justify-content-between flex-wrap gap-2">
          <div class="me-2">
            <div class="fw-bold">${item.title}</div>
            ${item.description ? `<div class="opacity-75">${item.description}</div>` : ''}
            <div class="d-flex gap-2 flex-wrap mt-2">
              ${s ? `<span class="badge-soft"><i class="bi bi-play-fill me-1"></i>${s}</span>` : ''}
              ${e ? `<span class="badge-soft"><i class="bi bi-flag me-1"></i>${e}</span>` : ''}
            </div>
          </div>
          <div>
            <a href="${item.link_url}" ${isExternal(item.link_url) ? 'target="_blank" rel="noopener"' : ''}
               class="btn btn-brand ripple">
              Go to Task <i class="bi bi-arrow-right-short"></i>
            </a>
          </div>
        </div>
      </div>
    `;
  };

  function renderCards() {
    const q = (searchInput.value || '').trim().toLowerCase();
    let list = TASK_CARDS.slice();
    if (q) {
      list = list.filter(t =>
        t.title.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q)
      );
    }
    if (!list.length) {
      cardsBox.innerHTML = `
        <div class="col-12">
          <div class="glass p-4 text-center opacity-75">No tasks match your search</div>
        </div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    list.forEach(item => {
      const col = document.createElement('div');
      col.className = 'col-12';
      col.innerHTML = cardHTML(item);
      frag.appendChild(col);
    });
    cardsBox.innerHTML = '';
    cardsBox.appendChild(frag);
  }

  // Debounced search
  let t = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(renderCards, 150);
  });

  // Copy UID from offcanvas (delegation)
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = $('#userUIDDrawer')?.textContent || '';
      if (!uid || uid === '...') return;
      try { await navigator.clipboard.writeText(uid); Common.toast('UID copied'); }
      catch { Common.toast('Could not copy'); }
    }
  });

  // Initial render
  renderCards();
});
