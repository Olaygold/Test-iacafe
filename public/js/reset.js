
// /js/reset.js
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function toast(msg, ms = 2400) {
    CafeUI.notify(msg ?? '', 'info');
  }

  function confettiBurst() {
    const cv = $('#confettiCanvas'); if (!cv) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = (cv.width = Math.floor(innerWidth * dpr));
    const h = (cv.height = Math.floor(innerHeight * dpr));
    Object.assign(cv.style, { position:'fixed', inset:'0', width:innerWidth+'px', height:innerHeight+'px', pointerEvents:'none', zIndex:2100 });
    const ctx = cv.getContext('2d');
    const colors = ['#ffd700', '#ffffff', '#7f00ff', '#b794f4'];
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

  // Success rings
  function startRings() {
    if (reduceMotion) return;
    const cv = $('#ringsCanvas'); if (!cv) return;
    const ctx = cv.getContext('2d'); const w = cv.width, h = cv.height; const cx = w/2, cy = h/2; let t = 0;
    function ring(r, width, color, speed, gap) {
      ctx.strokeStyle = color; ctx.lineWidth = width;
      const start = (t * speed) % (Math.PI * 2);
      ctx.beginPath(); ctx.arc(cx, cy, r, start, start + (Math.PI * 1.4)); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, r, start + gap, start + gap + (Math.PI * 0.8)); ctx.stroke();
    }
    (function step(){
      t += 0.02; ctx.clearRect(0,0,w,h); ctx.globalAlpha = 0.85;
      ring(56, 6, '#ffd700', 1.2, 1.6); ring(40, 5, '#ffffff', 1.8, 1.2); ring(24, 4, '#b794f4', 2.4, 0.9);
      requestAnimationFrame(step);
    })();
  }

  function getToken() {
    const url = new URL(location.href);
    const q = url.searchParams.get('token');
    if (q) return q;
    const parts = url.pathname.split('/').filter(Boolean); return parts.pop();
  }

  function particles() {
    if (reduceMotion) return;
    const canvas = $('#bgParticles'); if (!canvas) return;
    const ctx = canvas.getContext('2d'); let w, h, dpr, nodes;
    function resize() {
      dpr = Math.max(1, window.devicePixelRatio || 1);
      w = canvas.width = Math.floor(innerWidth * dpr);
      h = canvas.height = Math.floor(innerHeight * dpr);
      canvas.style.width = innerWidth + 'px'; canvas.style.height = innerHeight + 'px'; spawn();
    }
    function spawn() {
      const count = Math.min(100, Math.floor(innerWidth / 18));
      nodes = Array.from({ length: count }, () => ({
        x: Math.random() * w, y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.2 * dpr, vy: (Math.random() - 0.5) * 0.2 * dpr,
        r: Math.random() * (1.4 * dpr) + (0.6 * dpr)
      }));
    }
    function step() {
      ctx.clearRect(0,0,w,h); ctx.globalAlpha = 0.6;
      for (let i=0;i<nodes.length;i++){
        const p = nodes[i]; p.x += p.vx; p.y += p.vy; if (p.x<0||p.x>w) p.vx*=-1; if (p.y<0||p.y>h) p.vy*=-1;
        ctx.beginPath(); ctx.fillStyle='rgba(255,255,255,0.8)'; ctx.arc(p.x,p.y,p.r,0,Math.PI*2); ctx.fill();
        for (let j=i+1;j<nodes.length;j++){
          const q = nodes[j]; const dx=p.x-q.x, dy=p.y-q.y; const dist=Math.sqrt(dx*dx+dy*dy);
          if (dist<90*dpr){ ctx.globalAlpha=(1-dist/(90*dpr))*0.3; ctx.beginPath(); ctx.moveTo(p.x,p.y); ctx.lineTo(q.x,q.y); ctx.strokeStyle='#ffffff'; ctx.lineWidth=0.8*dpr; ctx.stroke(); ctx.globalAlpha=0.6; }
        }
      }
      requestAnimationFrame(step);
    }
    addEventListener('resize', resize); resize(); step();
  }

  function showSuccess() {
    const ov = document.getElementById('successOverlay'); if (!ov) return;
    ov.classList.add('open'); startRings(); confettiBurst();
  }

  document.addEventListener('DOMContentLoaded', () => {
    particles();

    const pwd  = $('#password'); const pwd2 = $('#confirmPassword');
    const t1 = $('#togglePwd'); const t2 = $('#togglePwd2');
    t1?.addEventListener('click', () => { const isPwd = pwd.type === 'password'; pwd.type = isPwd ? 'text' : 'password'; t1.innerHTML = isPwd ? '<i class="bi bi-eye-slash"></i>' : '<i class="bi bi-eye"></i>'; });
    t2?.addEventListener('click', () => { const isPwd = pwd2.type === 'password'; pwd2.type = isPwd ? 'text' : 'password'; t2.innerHTML = isPwd ? '<i class="bi bi-eye-slash"></i>' : '<i class="bi bi-eye"></i>'; });

    const form = $('#resetForm'); const btn  = $('#resetBtn');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = pwd.value.trim(); const p2 = pwd2.value.trim();
      if (!p1 || !p2) return toast('Please fill in both fields');
      if (p1 !== p2)  return toast('Passwords do not match');
      if (p1.length < 6) return toast('Password must be at least 6 characters');

      const token = getToken(); if (!token) return toast('Invalid reset link', 3000);

      btn.disabled = true; const old = btn.innerHTML; btn.innerHTML = 'Updating...';
      try {
        const res = await fetch(`/reset/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p1 }) });
        if (res.redirected) { showSuccess(); setTimeout(()=>location.href = res.url || '/login', 1500); return; }
        let data = {}; try { data = await res.json(); } catch { data = {}; }
        if (res.ok && (data.success === undefined || data.success)) {
          showSuccess(); setTimeout(()=>location.href = '/login', 1500);
        } else {
          const msg = data.msg || 'Failed to reset password'; toast(msg, 3000);
        }
      } catch { toast('Network error. Try again.', 3000); }
      finally { btn.disabled = false; btn.innerHTML = old; }
    });

    // ?error/ ?success support
    const url = new URL(location.href);
    const err = url.searchParams.get('error'); const ok = url.searchParams.get('success');
    if (err) toast(err, 3200);
    if (ok)  { toast(ok, 1600); showSuccess(); }
    url.searchParams.delete('error'); url.searchParams.delete('success'); history.replaceState({}, '', url.pathname + url.hash);
  });
})();
