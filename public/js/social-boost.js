/* ═══════════════════════════════════════════════════════════════════════
   /js/social-boost.js
   Rules:
   - User types ANY quantity freely — no auto-clamp while typing
   - Only validate on Place Order click
   - Show clear error if qty is outside min/max
   - Qty ↔ Amount sync (two-way) but never clamp while user types
   - Refill button on orders if service supports it
   - Cancel button on orders if service supports it
   - Live status polling every 30s for active orders
   ═══════════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {
  if (typeof Common !== 'undefined') {
    Common.greet?.();
    await Common.loadOffcanvas?.();
    await Common.loadDashboardPieces?.();
  }
  greet();
  await init();
});

/* ═══════════════════════════════════════════════════════════════
   UTILS
   ═══════════════════════════════════════════════════════════════ */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const fmt = n =>
  '₦' + (Math.round((n || 0) * 100) / 100)
    .toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[m]));
}

function trunc(s, len) {
  s = String(s || '');
  return s.length > len ? s.slice(0, len) + '…' : s;
}

function timeAgo(dateStr) {
  const d = new Date(dateStr);
  const diff = Math.floor((Date.now() - d) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/* ═══════════════════════════════════════════════════════════════
   ENDPOINTS
   ═══════════════════════════════════════════════════════════════ */

const EP = {
  services : '/api/smm/services',
  order    : '/api/smm/order',
  orders   : '/api/smm/orders',
  status   : id => `/api/smm/status/${id}`,
  refill   : '/api/smm/refill',
  cancel   : '/api/smm/cancel',
};

/* ═══════════════════════════════════════════════════════════════
   STATE
   ═══════════════════════════════════════════════════════════════ */

let SERVICES     = [];
let CATEGORY_MAP = new Map();
let SELECTED_SVC = null;
let termsAccepted = false;
let toastTimer    = null;
let pollTimer     = null;      // interval for live status polling
let lastEdited    = null;      // 'qty' | 'amt'

/* ═══════════════════════════════════════════════════════════════
   GREETING
   ═══════════════════════════════════════════════════════════════ */

function greet() {
  const h = new Date().getHours();
  const el = $('#greetingText');
  if (el) el.textContent =
    h < 12 ? 'Good morning!' : h < 17 ? 'Good afternoon!' : 'Good evening!';
}

/* ═══════════════════════════════════════════════════════════════
   TOAST
   ═══════════════════════════════════════════════════════════════ */

function showToast(type, title, message) {
    CafeUI.notify(message ?? '', type, title);
  }

function hideToast() {
  $('#toastNotification')?.classList.remove('show');
  if (toastTimer) clearTimeout(toastTimer);
}
window.hideToast = hideToast;

/* ═══════════════════════════════════════════════════════════════
   MODALS
   ═══════════════════════════════════════════════════════════════ */

function openModal(id) {
  const m = $(`#${id}`);
  if (!m) return;
  m.classList.add('open');
  m.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const m = $(`#${id}`);
  if (!m) return;
  m.classList.remove('open');
  m.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.modal-overlay.open')) {
    document.body.style.overflow = '';
  }
}

function closeAllModals() {
  $$('.modal-overlay').forEach(m => {
    m.classList.remove('open');
    m.setAttribute('aria-hidden', 'true');
  });
  document.body.style.overflow = '';
}

/* ═══════════════════════════════════════════════════════════════
   BUTTON LOADING
   ═══════════════════════════════════════════════════════════════ */

function setLoading(btn, on, text = 'Processing...') {
  if (!btn) return;
  if (on) {
    btn.dataset.orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
  } else {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.orig || btn.innerHTML;
    delete btn.dataset.orig;
  }
}

/* ═══════════════════════════════════════════════════════════════
   PLATFORM HELPER
   ═══════════════════════════════════════════════════════════════ */

function getPlatformInfo(text) {
  const n = (text || '').toLowerCase();
  if (n.includes('instagram')) return { cls: 'instagram', icon: 'bi-instagram' };
  if (n.includes('tiktok'))    return { cls: 'tiktok',    icon: 'bi-tiktok' };
  if (n.includes('youtube'))   return { cls: 'youtube',   icon: 'bi-youtube' };
  if (n.includes('facebook'))  return { cls: 'facebook',  icon: 'bi-facebook' };
  if (n.includes('twitter') || n.includes('tweet') || n.includes(' x '))
    return { cls: 'twitter', icon: 'bi-twitter-x' };
  if (n.includes('telegram'))  return { cls: 'telegram',  icon: 'bi-telegram' };
  if (n.includes('spotify'))   return { cls: 'spotify',   icon: 'bi-spotify' };
  return { cls: 'default', icon: 'bi-rocket-takeoff-fill' };
}

/* ═══════════════════════════════════════════════════════════════
   STATUS HELPERS
   ═══════════════════════════════════════════════════════════════ */

const STATUS_CLASS = {
  completed  : 'completed',
  processing : 'processing',
  'in progress': 'processing',
  pending    : 'pending',
  partial    : 'partial',
  failed     : 'failed',
  cancelled  : 'cancelled',
  canceled   : 'cancelled',
};

const STATUS_ICON = {
  completed  : 'bi-check-circle-fill',
  processing : 'bi-arrow-repeat',
  'in progress': 'bi-arrow-repeat',
  pending    : 'bi-clock-fill',
  partial    : 'bi-pie-chart-fill',
  failed     : 'bi-x-circle-fill',
  cancelled  : 'bi-slash-circle',
  canceled   : 'bi-slash-circle',
};

function statusClass(s) { return STATUS_CLASS[(s || '').toLowerCase()] || 'pending'; }
function statusIcon(s)  { return STATUS_ICON[(s || '').toLowerCase()]  || 'bi-clock-fill'; }

/* ═══════════════════════════════════════════════════════════════
   INIT
   ═══════════════════════════════════════════════════════════════ */

async function init() {
  bindUI();
  await loadServices();
  await loadRecentOrders();
  startPolling();
}

/* ═══════════════════════════════════════════════════════════════
   BIND UI
   ═══════════════════════════════════════════════════════════════ */

function bindUI() {

  // ── Category select ──────────────────────────────────────────
  $('#categorySelect')?.addEventListener('change', e => {
    const cat = e.target.value;
    populateServicesForCategory(cat);
    hideServiceDetail();
    hideOrderForm();
  });

  // ── Service select ───────────────────────────────────────────
  $('#serviceSelect')?.addEventListener('change', e => {
    setServiceById(e.target.value);
  });

  // ── Search ───────────────────────────────────────────────────
  const searchEl = $('#serviceSearch');
  searchEl?.addEventListener('input', () => {
    const q = searchEl.value.trim().toLowerCase();
    $('#clearSearch')?.classList.toggle('show', !!q);
    filterAndRender(q);
  });

  $('#clearSearch')?.addEventListener('click', () => {
    if (searchEl) searchEl.value = '';
    $('#clearSearch')?.classList.remove('show');
    filterAndRender('');
    searchEl?.focus();
  });

  // ── Platform pills ───────────────────────────────────────────
  $('#platformFilter')?.addEventListener('click', e => {
    const pill = e.target.closest('.platform-pill');
    if (!pill) return;
    $$('.platform-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    const platform = pill.dataset.platform;
    const filtered = platform === 'all'
      ? SERVICES
      : SERVICES.filter(s =>
          (s.name + ' ' + s.category).toLowerCase().includes(platform));
    renderServicesList(filtered);
  });

  // ── Quantity field ───────────────────────────────────────────
  // User can type ANYTHING freely — we never clamp while typing
  $('#quantity')?.addEventListener('input', () => {
    lastEdited = 'qty';
    syncAmount();   // only updates amount field from qty
    updateSummary();
    clearQtyError();
  });

  // ── Amount field ─────────────────────────────────────────────
  // User types NGN amount → we calculate what qty that buys
  $('#amountNgn')?.addEventListener('input', () => {
    lastEdited = 'amt';
    syncQtyFromAmount();
    updateSummary();
    clearQtyError();
  });

  // ── Custom comments textarea ─────────────────────────────────
  $('#commentsText')?.addEventListener('input', () => {
    updateSummary();
    clearQtyError();
  });

  // ── Target link ──────────────────────────────────────────────
  $('#targetLink')?.addEventListener('input', () => {
    clearQtyError();
  });

  // ── Terms toggle ─────────────────────────────────────────────
  $('#termsToggle')?.addEventListener('click', () => {
    termsAccepted = !termsAccepted;
    $('#termsTrack')?.classList.toggle('on', termsAccepted);
    updatePlaceBtn();
  });

  // ── Place order ──────────────────────────────────────────────
  $('#placeOrderBtn')?.addEventListener('click', handlePlaceOrder);

  // ── Confirm modal ─────────────────────────────────────────────
  $('#cancelOrderBtn')?.addEventListener('click', () => closeModal('confirmModal'));
  $('#confirmOrderBtn')?.addEventListener('click', confirmOrder);

  // ── PIN toggle ───────────────────────────────────────────────
  $('#toggleConfirmPin')?.addEventListener('click', () => {
    const pin = $('#confirmPin');
    if (!pin) return;
    const show = pin.type === 'password';
    pin.type = show ? 'text' : 'password';
    const i = $('#toggleConfirmPin i');
    if (i) i.className = `bi bi-eye${show ? '-slash' : ''}`;
  });

  // ── Success modal done ───────────────────────────────────────
  $('#closeSuccessBtn')?.addEventListener('click', () => closeModal('successModal'));

  // ── Refresh orders ───────────────────────────────────────────
  $('#refreshOrders')?.addEventListener('click', loadRecentOrders);

  // ── Backdrop clicks ──────────────────────────────────────────
  ['confirmModal', 'successModal'].forEach(id => {
    $(`#${id}`)?.addEventListener('click', e => {
      if (e.target === $(`#${id}`)) closeModal(id);
    });
  });

  // ── ESC key ──────────────────────────────────────────────────
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeAllModals();
  });
}

/* ═══════════════════════════════════════════════════════════════
   FILTER & RENDER (search + current category)
   ═══════════════════════════════════════════════════════════════ */

function filterAndRender(q) {
  const catVal = $('#categorySelect')?.value;
  const base   = catVal ? (CATEGORY_MAP.get(catVal) || []) : SERVICES;
  const list   = q
    ? base.filter(s =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q))
    : base;
  renderServicesList(list);
}

/* ═══════════════════════════════════════════════════════════════
   LOAD SERVICES FROM SERVER
   ═══════════════════════════════════════════════════════════════ */

async function loadServices() {
  try {
    const res  = await fetch(EP.services, { credentials: 'include' });
    const data = await res.json();
    if (!data.success || !Array.isArray(data.services)) throw new Error('Bad response');

    SERVICES = data.services;
    buildCategoryMap();
    populateCategories();
    renderServicesList(SERVICES);

    const badge = $('#serviceCountBadge');
    if (badge) badge.textContent = `${SERVICES.length} Services`;

  } catch (err) {
    console.error('Services load failed:', err);
    const wrap = $('#servicesList');
    if (wrap) wrap.innerHTML = `
      <div class="empty-state">
        <i class="bi bi-exclamation-triangle"></i>
        <h5>Failed to Load</h5>
        <p>Please refresh the page to try again.</p>
      </div>`;
    showToast('error', 'Error', 'Could not load services');
  }
}

/* ═══════════════════════════════════════════════════════════════
   BUILD CATEGORY MAP
   ═══════════════════════════════════════════════════════════════ */

function buildCategoryMap() {
  CATEGORY_MAP = new Map();
  for (const svc of SERVICES) {
    if (!CATEGORY_MAP.has(svc.category)) CATEGORY_MAP.set(svc.category, []);
    CATEGORY_MAP.get(svc.category).push(svc);
  }
}

/* ═══════════════════════════════════════════════════════════════
   POPULATE CATEGORIES DROPDOWN
   ═══════════════════════════════════════════════════════════════ */

function populateCategories() {
  const sel = $('#categorySelect');
  if (!sel) return;
  sel.innerHTML = '<option value="" disabled selected>Select Category</option>';
  [...CATEGORY_MAP.keys()].sort((a, b) => a.localeCompare(b)).forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    sel.appendChild(opt);
  });
}

/* ═══════════════════════════════════════════════════════════════
   POPULATE SERVICES DROPDOWN (after category pick)
   ═══════════════════════════════════════════════════════════════ */

function populateServicesForCategory(cat) {
  const arr = CATEGORY_MAP.get(cat) || [];
  const sel = $('#serviceSelect');
  if (!sel) return;
  sel.disabled = false;
  sel.innerHTML = '<option value="" disabled selected>Select Service</option>';
  arr.forEach(svc => {
    const opt = document.createElement('option');
    opt.value = String(svc.id);
    opt.textContent = svc.name;
    sel.appendChild(opt);
  });
  renderServicesList(arr);
}

/* ═══════════════════════════════════════════════════════════════
   RENDER BROWSE LIST
   ═══════════════════════════════════════════════════════════════ */

function renderServicesList(list) {
  const wrap = $('#servicesList');
  if (!wrap) return;

  const badge = $('#serviceCountBadge');
  if (badge) badge.textContent = `${list.length} Services`;

  if (!list.length) {
    wrap.innerHTML = `
      <div class="empty-state" style="padding:30px 20px">
        <i class="bi bi-search"></i>
        <h5>No Services Found</h5>
        <p>Try a different search or category</p>
      </div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach(svc => {
    const p    = getPlatformInfo(svc.name + ' ' + svc.category);
    const card = document.createElement('div');
    card.className = 'browse-card';
    card.dataset.id = svc.id;
    card.innerHTML = `
      <div class="browse-icon ${p.cls}">
        <i class="bi ${p.icon}"></i>
      </div>
      <div class="browse-info">
        <div class="browse-name">${escapeHtml(svc.name)}</div>
        <div class="browse-meta">
          ${escapeHtml(svc.category)}
          • Min: ${Number(svc.min).toLocaleString()}
          • Max: ${Number(svc.max).toLocaleString()}
        </div>
        <div class="browse-rate">${fmt(svc.rate_ngn_per_1k)} / 1K</div>
      </div>
      <button class="browse-select-btn" data-id="${svc.id}" aria-label="Select ${escapeHtml(svc.name)}">
        Select
      </button>`;
    frag.appendChild(card);
  });

  wrap.innerHTML = '';
  wrap.appendChild(frag);

  // Event delegation — one listener on the container
  wrap.addEventListener('click', onBrowseClick, { once: true });
  // Re-attach after each render
  wrap._clickHandler = onBrowseClick;
}

function onBrowseClick(e) {
  const btn  = e.target.closest('.browse-select-btn');
  const card = e.target.closest('.browse-card');
  const id   = btn?.dataset.id || card?.dataset.id;
  if (!id) return;
  setServiceById(id);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  // Re-attach for next click (once:true removed it)
  const wrap = $('#servicesList');
  if (wrap) wrap.addEventListener('click', onBrowseClick, { once: true });
}

/* ═══════════════════════════════════════════════════════════════
   SET SELECTED SERVICE
   ═══════════════════════════════════════════════════════════════ */

function setServiceById(localId) {
  const svc = SERVICES.find(s => String(s.id) === String(localId));
  if (!svc) return;

  SELECTED_SVC = svc;

  // Sync category dropdown
  const catSel = $('#categorySelect');
  if (catSel && catSel.value !== svc.category) {
    catSel.value = svc.category;
    populateServicesForCategory(svc.category);
  }

  // Sync service dropdown
  const svcSel = $('#serviceSelect');
  if (svcSel) svcSel.value = String(svc.id);

  showServiceDetail(svc);
  showOrderForm(svc);

  // Clear inputs — user starts fresh for new service
  setVal('#quantity', '');
  setVal('#amountNgn', '');
  setVal('#targetLink', '');
  setVal('#commentsText', '');
  lastEdited = null;

  clearQtyError();
  updateSummary();
  updatePlaceBtn();
}

function setVal(sel, v) {
  const el = $(sel);
  if (el) el.value = v;
}

/* ═══════════════════════════════════════════════════════════════
   SHOW / HIDE SERVICE DETAIL CARD
   ═══════════════════════════════════════════════════════════════ */

function showServiceDetail(svc) {
  const card = $('#serviceDetailCard');
  if (!card) return;
  card.classList.add('show');

  setText('#svcName',     svc.name);
  setText('#svcCategory', svc.category);
  setText('#svcType',     svc.type || 'Default');
  setText('#svcMin',      Number(svc.min).toLocaleString());
  setText('#svcMax',      Number(svc.max).toLocaleString());
  setText('#svcRate',     fmt(svc.rate_ngn_per_1k) + ' / 1K');
  setText('#svcETA',      'Varies');

  const show = (sel, v) => {
    const el = $(sel);
    if (el) el.style.display = v ? 'inline-flex' : 'none';
  };
  show('#svcCancelable', svc.cancelable);
  show('#svcRefill',     svc.refill);
  show('#svcDripfeed',   svc.dripfeed);
}

function hideServiceDetail() {
  $('#serviceDetailCard')?.classList.remove('show');
}

function setText(sel, v) {
  const el = $(sel);
  if (el) el.textContent = v;
}

/* ═══════════════════════════════════════════════════════════════
   SHOW / HIDE ORDER FORM
   ═══════════════════════════════════════════════════════════════ */

function showOrderForm(svc) {
  const form  = $('#orderFormSection');
  const empty = $('#emptyState');

  if (form)  form.classList.add('show');
  if (empty) empty.style.display = 'none';

  // Custom comments
  const isCustom   = (svc.type || '').toLowerCase().includes('custom');
  const commentsWrap = $('#commentsWrap');
  if (commentsWrap) commentsWrap.style.display = isCustom ? 'block' : 'none';

  // Qty hint — show min/max so user knows the range
  const hint = $('#qtyHint');
  if (hint) hint.innerHTML =
    `<i class="bi bi-info-circle"></i>
     Min: <strong>${Number(svc.min).toLocaleString()}</strong>
     &nbsp;•&nbsp;
     Max: <strong>${Number(svc.max).toLocaleString()}</strong>`;

  // Clear previous alerts
  $('#orderError')?.classList.remove('show');
  $('#orderSuccess')?.classList.remove('show');
}

function hideOrderForm() {
  $('#orderFormSection')?.classList.remove('show');
  $('#emptyState') && ($('#emptyState').style.display = '');
}

/* ═══════════════════════════════════════════════════════════════
   QUANTITY ↔ AMOUNT SYNC
   Rules:
   - User types qty freely → compute amount (display only, no clamp)
   - User types amount → compute what qty that buys (display only)
   - We NEVER change what the user is actively typing
   - NEVER clamp/replace the qty field while user types
   ═══════════════════════════════════════════════════════════════ */

function syncAmount() {
  // Called when qty changes — update amount field
  if (!SELECTED_SVC) return;
  const qty  = Number($('#quantity')?.value);
  const rate = Number(SELECTED_SVC.rate_ngn_per_1k || 0);
  const amtEl = $('#amountNgn');
  if (!amtEl) return;

  if (qty > 0 && rate > 0) {
    const amt = (qty / 1000) * rate;
    amtEl.value = (Math.round(amt * 100) / 100);
  } else {
    amtEl.value = '';
  }
}

function syncQtyFromAmount() {
  // Called when amount changes — update qty field
  if (!SELECTED_SVC) return;
  const amt  = Number($('#amountNgn')?.value);
  const rate = Number(SELECTED_SVC.rate_ngn_per_1k || 0);
  const qtyEl = $('#quantity');
  if (!qtyEl) return;

  if (amt > 0 && rate > 0) {
    // How many units can you buy with this amount?
    const qty = Math.floor((amt * 1000) / rate);
    qtyEl.value = qty > 0 ? qty : '';
    // Recalculate exact amount from the integer qty
    const exact = (qty / 1000) * rate;
    const amtEl = $('#amountNgn');
    if (amtEl && qty > 0) amtEl.value = Math.round(exact * 100) / 100;
  } else {
    qtyEl.value = '';
  }
}

/* ═══════════════════════════════════════════════════════════════
   UPDATE SUMMARY CARD
   ═══════════════════════════════════════════════════════════════ */

function updateSummary() {
  if (!SELECTED_SVC) return;
  const svc  = SELECTED_SVC;
  const rate = Number(svc.rate_ngn_per_1k || 0);

  // For custom comments — qty = number of lines
  const isCustom = (svc.type || '').toLowerCase().includes('custom');
  let qty;
  if (isCustom) {
    const lines = ($('#commentsText')?.value || '')
      .split('\n').map(s => s.trim()).filter(Boolean);
    qty = lines.length;
    setVal('#quantity', qty || '');
  } else {
    qty = Number($('#quantity')?.value || 0);
  }

  const est = qty > 0 && rate > 0 ? (qty / 1000) * rate : 0;

  setText('#sumService', trunc(svc.name, 25));
  setText('#sumQty',     qty > 0 ? qty.toLocaleString() : '0');
  setText('#sumRate',    fmt(rate));
  setText('#estPrice',   fmt(est));

  updatePlaceBtn();
}

/* ═══════════════════════════════════════════════════════════════
   UPDATE PLACE ORDER BUTTON STATE
   Only enables button when everything is valid
   ═══════════════════════════════════════════════════════════════ */

function updatePlaceBtn() {
  const btn = $('#placeOrderBtn');
  if (!btn) return;

  if (!SELECTED_SVC || !termsAccepted) {
    btn.disabled = true;
    return;
  }

  const link = ($('#targetLink')?.value || '').trim();
  const qty  = Number($('#quantity')?.value || 0);

  // Must have a link and a non-zero quantity
  const ok = link.length > 0 && qty > 0;
  btn.disabled = !ok;
}

/* ═══════════════════════════════════════════════════════════════
   QTY ERROR DISPLAY
   ═══════════════════════════════════════════════════════════════ */

function showQtyError(msg) {
  const errCard = $('#orderError');
  const errText = $('#orderErrorText');
  if (errText) errText.textContent = msg;
  if (errCard) errCard.classList.add('show');
  showToast('error', 'Invalid Quantity', msg);
  setTimeout(() => errCard?.classList.remove('show'), 6000);
}

function clearQtyError() {
  $('#orderError')?.classList.remove('show');
}

/* ═══════════════════════════════════════════════════════════════
   HANDLE PLACE ORDER CLICK
   — This is where we validate qty AFTER user clicks
   ═══════════════════════════════════════════════════════════════ */

function handlePlaceOrder() {
  if (!SELECTED_SVC) {
    showToast('error', 'No Service', 'Please select a service first.');
    return;
  }

  const svc  = SELECTED_SVC;
  const link = ($('#targetLink')?.value || '').trim();
  const qty  = Number($('#quantity')?.value || 0);
  const min  = Number(svc.min);
  const max  = Number(svc.max);

  // ── Validate link ──────────────────────────────────────────
  if (!link) {
    showQtyError('Please enter a target link or username.');
    $('#targetLink')?.focus();
    return;
  }

  // ── Validate quantity ──────────────────────────────────────
  if (!qty || isNaN(qty)) {
    showQtyError('Please enter a quantity.');
    $('#quantity')?.focus();
    return;
  }

  if (qty < min) {
    showQtyError(
      `Quantity too low. Minimum for this service is ${min.toLocaleString()}.`
    );
    $('#quantity')?.focus();
    return;
  }

  if (qty > max) {
    showQtyError(
      `Quantity too high. Maximum for this service is ${max.toLocaleString()}.`
    );
    $('#quantity')?.focus();
    return;
  }

  if (!termsAccepted) {
    showToast('warning', 'Terms Required', 'Please accept the Terms & Conditions.');
    return;
  }

  // All valid — open confirm modal
  openConfirmModal();
}

/* ═══════════════════════════════════════════════════════════════
   OPEN CONFIRM MODAL
   ═══════════════════════════════════════════════════════════════ */

function openConfirmModal() {
  const svc  = SELECTED_SVC;
  const link = ($('#targetLink')?.value || '').trim();
  const qty  = Number($('#quantity')?.value || 0);
  const rate = Number(svc.rate_ngn_per_1k || 0);
  const amt  = (qty / 1000) * rate;

  setText('#confirmService', trunc(svc.name, 35));
  setText('#confirmTarget',  trunc(link, 35));
  setText('#confirmQty',     qty.toLocaleString());
  setText('#confirmAmount',  fmt(amt));

  setVal('#confirmPin', '');
  $('#confirmErr')?.classList.remove('show');

  openModal('confirmModal');
}

/* ═══════════════════════════════════════════════════════════════
   CONFIRM & PLACE ORDER (API call)
   ═══════════════════════════════════════════════════════════════ */

async function confirmOrder() {
  const btn = $('#confirmOrderBtn');
  const svc = SELECTED_SVC;
  if (!svc) return;

  const link     = ($('#targetLink')?.value || '').trim();
  const qty      = Number($('#quantity')?.value || 0);
  const isCustom = (svc.type || '').toLowerCase().includes('custom');
  const comments = isCustom ? ($('#commentsText')?.value || undefined) : undefined;
  const pin      = ($('#confirmPin')?.value || '').trim() || undefined;

  setLoading(btn, true, 'Placing Order...');

  try {
    const res  = await fetch(EP.order, {
      method      : 'POST',
      headers     : { 'Content-Type': 'application/json' },
      credentials : 'include',
      body        : JSON.stringify({ serviceId: svc.id, link, quantity: qty, comments, pin }),
    });

    const data = await res.json();

    if (!res.ok || data.success === false) {
      throw new Error(data.msg || data.message || 'Order failed');
    }

    // ── Success flow ─────────────────────────────────────────
    closeModal('confirmModal');
    openModal('processingModal');
    await delay(900);
    closeModal('processingModal');

    // Populate success modal
    setText('#successOrderId',  String(data.order_id || data.id || 'N/A'));
    setText('#successService',  trunc(svc.name, 35));
    setText('#successAmount',   fmt(data.amount_ngn || (qty / 1000) * svc.rate_ngn_per_1k));
    const msg = $('#successMessage');
    if (msg) msg.textContent = 'Your order has been placed successfully! 🚀';

    openModal('successModal');
    showToast('success', 'Order Placed!', 'Your social boost order is processing 🚀');

    // Confetti
    if (typeof Common !== 'undefined' && Common.confettiBurst) Common.confettiBurst();

    // Reset form
    resetForm();

    // Refresh wallet + orders
    await loadRecentOrders();
    if (typeof Common !== 'undefined' && Common.loadDashboardPieces) Common.loadDashboardPieces();

  } catch (err) {
    console.error('Order error:', err);
    closeModal('processingModal');

    const errText = $('#confirmErrText');
    const errEl   = $('#confirmErr');
    if (errText) errText.textContent = err.message || 'Failed to place order. Try again.';
    if (errEl)   errEl.classList.add('show');

    openModal('confirmModal');
    showToast('error', 'Order Failed', err.message || 'Please try again.');

  } finally {
    setLoading(btn, false);
  }
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ═══════════════════════════════════════════════════════════════
   RESET FORM AFTER ORDER
   ═══════════════════════════════════════════════════════════════ */

function resetForm() {
  ['#targetLink','#commentsText','#quantity','#amountNgn'].forEach(s => setVal(s, ''));
  termsAccepted = false;
  lastEdited    = null;
  SELECTED_SVC  = null;

  $('#termsTrack')?.classList.remove('on');
  hideServiceDetail();
  hideOrderForm();
  clearQtyError();
  updateSummary();
  updatePlaceBtn();

  // Reset dropdowns
  const catSel = $('#categorySelect');
  if (catSel) catSel.value = '';
  const svcSel = $('#serviceSelect');
  if (svcSel) { svcSel.disabled = true; svcSel.innerHTML = '<option value="" disabled selected>Select a category first</option>'; }
}

/* ═══════════════════════════════════════════════════════════════
   LOAD RECENT ORDERS
   ═══════════════════════════════════════════════════════════════ */

async function loadRecentOrders() {
  const box = $('#recentSocialOrders');
  if (!box) return;

  box.innerHTML = skeletonHTML();

  try {
    const res  = await fetch(EP.orders, { credentials: 'include' });
    const data = await res.json();
    const orders = Array.isArray(data) ? data : (data.orders || data.data || []);

    if (!orders.length) {
      box.innerHTML = `
        <div class="empty-state" style="padding:30px 20px">
          <i class="bi bi-inbox"></i>
          <h5>No Orders Yet</h5>
          <p>Your social boost orders will appear here</p>
        </div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    orders.slice(0, 10).forEach(o => renderOrderItem(o, frag));
    box.innerHTML = '';
    box.appendChild(frag);

    // Bind refill / cancel buttons
    bindOrderActions(box);

  } catch (err) {
    console.error('Orders load failed:', err);
    box.innerHTML = `
      <div class="empty-state" style="padding:30px 20px">
        <i class="bi bi-exclamation-triangle"></i>
        <h5>Failed to Load</h5>
        <p>Could not load orders</p>
      </div>`;
  }
}

/* ═══════════════════════════════════════════════════════════════
   RENDER ONE ORDER ITEM
   ═══════════════════════════════════════════════════════════════ */

function renderOrderItem(o, container) {
  const st  = (o.status || 'processing').toLowerCase();
  const p   = getPlatformInfo(o.service_name || '');
  const sc  = statusClass(st);
  const si  = statusIcon(st);

  // Active = can still do things
  const isActive = ['processing', 'pending', 'in progress', 'partial'].includes(st);

  // Refill / cancel button HTML
  const refillBtn = o.refill
    ? `<button class="browse-select-btn" style="font-size:0.72rem;padding:5px 10px;"
         data-action="refill" data-id="${o.id}" title="Request Refill">
         <i class="bi bi-arrow-repeat"></i> Refill
       </button>`
    : '';

  const cancelBtn = (o.cancelable && isActive)
    ? `<button class="browse-select-btn"
         style="font-size:0.72rem;padding:5px 10px;background:rgba(239,68,68,.15);border-color:rgba(239,68,68,.3);color:#ef4444;"
         data-action="cancel" data-id="${o.id}" title="Cancel Order">
         <i class="bi bi-x-circle"></i> Cancel
       </button>`
    : '';

  const div = document.createElement('div');
  div.className = 'order-item';
  div.dataset.orderId = o.id;
  div.innerHTML = `
    <div class="order-platform ${p.cls}">
      <i class="bi ${p.icon}"></i>
    </div>
    <div class="order-details">
      <div class="order-name">${escapeHtml(o.service_name || 'Social Service')}</div>
      <div class="order-meta">
        <span title="${escapeHtml(o.link || '')}">${escapeHtml(trunc(o.link || '', 28))}</span>
        ${o.quantity ? `<span>•</span><span>${Number(o.quantity).toLocaleString()}</span>` : ''}
        <span>•</span>
        <span>${timeAgo(o.created_at)}</span>
      </div>
      ${refillBtn || cancelBtn
        ? `<div class="row-actions" style="margin-top:8px;gap:6px;">
             ${refillBtn}${cancelBtn}
           </div>`
        : ''}
    </div>
    <div class="order-right">
      <div class="order-amount">${fmt(o.amount_ngn || 0)}</div>
      <span class="order-status ${sc}" data-status-badge="${o.id}">
        <i class="bi ${si}"></i> ${st}
      </span>
      ${o.remains != null ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">Remains: ${o.remains}</div>` : ''}
    </div>`;

  container.appendChild(div);
}

/* ═══════════════════════════════════════════════════════════════
   BIND REFILL / CANCEL BUTTONS ON ORDER LIST
   ═══════════════════════════════════════════════════════════════ */

function bindOrderActions(box) {
  box.addEventListener('click', async e => {
    const btn    = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id     = btn.dataset.id;

    if (action === 'refill') await doRefill(id, btn);
    if (action === 'cancel') await doCancel(id, btn);
  });
}

/* ═══════════════════════════════════════════════════════════════
   REFILL
   ═══════════════════════════════════════════════════════════════ */

async function doRefill(localOrderId, btn) {
  if (!await CafeUI.confirm('Request a refill for this order?')) return;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';

  try {
    const res  = await fetch(EP.refill, {
      method      : 'POST',
      headers     : { 'Content-Type': 'application/json' },
      credentials : 'include',
      body        : JSON.stringify({ orderId: localOrderId }),
    });
    const data = await res.json();

    if (!res.ok || data.error) throw new Error(data.error || data.msg || 'Refill failed');

    showToast('success', 'Refill Requested', `Refill ID: ${data.refill}`);
    btn.innerHTML = '<i class="bi bi-check-circle-fill"></i> Requested';
    btn.style.color = '#22c55e';

  } catch (err) {
    showToast('error', 'Refill Failed', err.message);
    btn.innerHTML = orig;
    btn.disabled  = false;
  }
}

/* ═══════════════════════════════════════════════════════════════
   CANCEL
   ═══════════════════════════════════════════════════════════════ */

async function doCancel(localOrderId, btn) {
  if (!await CafeUI.confirm('Cancel this order? This cannot be undone.')) return;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';

  try {
    const res  = await fetch(EP.cancel, {
      method      : 'POST',
      headers     : { 'Content-Type': 'application/json' },
      credentials : 'include',
      body        : JSON.stringify({ orderIds: [Number(localOrderId)] }),
    });
    const data = await res.json();

    // Provider returns array — check for error on our order
    const result = Array.isArray(data)
      ? data.find(r => String(r.order) === String(localOrderId))
      : data;

    if (result?.cancel?.error) throw new Error(result.cancel.error);

    showToast('success', 'Order Cancelled', 'The order has been cancelled.');
    btn.innerHTML = '<i class="bi bi-slash-circle"></i> Cancelled';
    btn.style.color = '#9ca3af';

    // Update status badge in the UI
    const badge = document.querySelector(`[data-status-badge="${localOrderId}"]`);
    if (badge) {
      badge.className = 'order-status cancelled';
      badge.innerHTML = `<i class="bi bi-slash-circle"></i> cancelled`;
    }

  } catch (err) {
    showToast('error', 'Cancel Failed', err.message);
    btn.innerHTML = orig;
    btn.disabled  = false;
  }
}

/* ═══════════════════════════════════════════════════════════════
   LIVE STATUS POLLING
   Polls every 30s for any orders that are pending/processing
   Updates badges in the UI without full reload
   ═══════════════════════════════════════════════════════════════ */

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(pollActiveOrders, 30_000);
}

async function pollActiveOrders() {
  // Find all order items currently showing an active status
  const activeItems = $$('[data-order-id]').filter(el => {
    const badge = el.querySelector('[data-status-badge]');
    if (!badge) return false;
    const st = badge.textContent.trim().toLowerCase();
    return ['pending', 'processing', 'in progress'].some(s => st.includes(s));
  });

  if (!activeItems.length) return;

  for (const item of activeItems) {
    const id = item.dataset.orderId;
    try {
      const res  = await fetch(EP.status(id), { credentials: 'include' });
      const data = await res.json();
      if (!data.success) continue;

      const st    = (data.provider?.status || '').toLowerCase();
      const badge = item.querySelector(`[data-status-badge="${id}"]`);
      if (!badge) continue;

      const sc = statusClass(st);
      const si = statusIcon(st);
      badge.className = `order-status ${sc}`;
      badge.innerHTML = `<i class="bi ${si}"></i> ${st}`;

      // Update remains if available
      if (data.provider?.remains != null) {
        let remainsEl = item.querySelector('.remains-label');
        if (!remainsEl) {
          remainsEl = document.createElement('div');
          remainsEl.className = 'remains-label';
          remainsEl.style.cssText = 'font-size:0.72rem;color:var(--text-muted);margin-top:4px;';
          item.querySelector('.order-right')?.appendChild(remainsEl);
        }
        remainsEl.textContent = `Remains: ${data.provider.remains}`;
      }

      // If now completed/failed — hide cancel button
      if (['completed', 'failed', 'cancelled', 'partial'].includes(st)) {
        item.querySelector('[data-action="cancel"]')?.remove();
      }

    } catch (err) {
      // Silent fail — just wait for next poll
    }
  }
}

/* ═══════════════════════════════════════════════════════════════
   SKELETON HTML
   ═══════════════════════════════════════════════════════════════ */

function skeletonHTML() {
  return `
    <div style="padding:14px">
      <div class="skeleton-line" style="width:70%"></div>
      <div class="skeleton-line" style="width:50%"></div>
    </div>
    <div style="padding:14px">
      <div class="skeleton-line" style="width:65%"></div>
      <div class="skeleton-line" style="width:45%"></div>
    </div>
    <div style="padding:14px">
      <div class="skeleton-line" style="width:60%"></div>
      <div class="skeleton-line" style="width:40%"></div>
    </div>`;
}
