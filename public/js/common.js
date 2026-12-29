
// /js/common.js (replace the toast() only)
const Common = (() => {
  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  function greet() {
    const h = new Date().getHours();
    const txt = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const g = $('#greetingText');
    if (g) g.textContent = txt + '!';
  }

  // Unified toast (same as Data page: #toast.toast-floating)
  let toastTimer;
  function toast(msg, _type = 'info', ms = 2400) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    el.classList.add('animate-pop');     // tiny pop
    setTimeout(() => el.classList.remove('animate-pop'), 200);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function confettiBurst() {
    const cv = $('#confettiCanvas');
    if (!cv) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = (cv.width = Math.floor(innerWidth * dpr));
    const h = (cv.height = Math.floor(innerHeight * dpr));
    Object.assign(cv.style, { position:'fixed', inset:'0', width:innerWidth+'px', height:innerHeight+'px', pointerEvents:'none', zIndex:2100 });
    const ctx = cv.getContext('2d');
    const colors = ['#bbf394', '#ffffff', '#00785f', '#87dfbf'];
    const parts = Array.from({ length: 140 }, () => ({
      x: Math.random() * w, y: -20, r: Math.random() * 6 + 3,
      vx: (Math.random() - 0.5) * 3 * dpr, vy: (Math.random() - 0.5) * 2 * dpr + 2,
      rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.2,
      c: colors[Math.floor(Math.random() * colors.length)]
    }));
    let alive = true;
    (function tick(){
      ctx.clearRect(0,0,w,h);
      alive = false;
      for (const p of parts) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.02 * dpr; p.rot += p.vr;
        if (p.y < h + 40) alive = true;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillStyle = p.c; ctx.fillRect(-p.r, -p.r, p.r*2, p.r*2);
        ctx.restore();
      }
      if (alive) requestAnimationFrame(tick); else setTimeout(()=>ctx.clearRect(0,0,w,h),300);
    })();
  }

  async function loadOffcanvas() {
    try {
      const slot = $('#offcanvasSlot');
      if (!slot) return;
      const resp = await fetch('/components/offcanvas.html', { cache: 'no-cache' });
      slot.innerHTML = await resp.text();
    } catch (e) { console.warn('Offcanvas load failed:', e); }
  }

  async function loadDashboardPieces() {
    try {
      const res = await fetch('/api/dashboard');
      const data = await res.json();
      if (!data.success) return;
      const name = data.user.full_name;
      const balance = '₦' + Number(data.user.balance || 0).toLocaleString('en-NG',{minimumFractionDigits:2,maximumFractionDigits:2});

      $('#userNameHeader') && ($('#userNameHeader').textContent = name);
      $('#walletHeader')   && ($('#walletHeader').textContent   = balance);

      $('#userNameDrawer')      && ($('#userNameDrawer').textContent     = name);
      $('#userEmailDrawer')     && ($('#userEmailDrawer').textContent    = data.user.email);
      $('#userUIDDrawer')       && ($('#userUIDDrawer').textContent      = data.user.uid);
      $('#walletBalanceDrawer') && ($('#walletBalanceDrawer').textContent = balance);
    } catch (e) { console.warn('Header pieces failed:', e); }
  }

  return { $, $$, greet, toast, confettiBurst, loadOffcanvas, loadDashboardPieces };
})();
