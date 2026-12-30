
/* ═══════════════════════════════════════════════════════════════════════
   /js/spin.js - CASINO EDITION
   ─ Keeps your exact working backend logic
   ─ Adds: Win overlay, Toast, Casino UI, Buy spin updates
   ═══════════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {

  /* ─────────────────────────────────────────────
     SHARED INIT
     ───────────────────────────────────────────── */
  Common.greet();
  await Common.loadOffcanvas();
  await Common.loadDashboardPieces();

  /* ─────────────────────────────────────────────
     ELEMENTS (your exact original selectors)
     ───────────────────────────────────────────── */
  const $ = (s, r = document) => r.querySelector(s);

  const canvas      = $('#wheel');
  const ctx         = canvas.getContext('2d');
  const spinBtn     = $('#spinBtn');
  const chancesEl   = $('#chances');
  const recentWinsEl = $('#recentWins');
  const errorEl     = $('#spinError');          // now a div with .show class

  /* ─────────────────────────────────────────────
     NEW UI ELEMENTS (casino additions)
     ───────────────────────────────────────────── */
  const winOverlay    = $('#winOverlay');
  const winAmountEl   = $('#winAmountDisplay');
  const winTrophyEl   = $('#winTrophy');
  const winCloseBtn   = $('#winCloseBtn');
  const processingEl  = $('#processingOverlay');
  const toastEl       = $('#toastNotification');
  const confCanvas    = $('#confettiCanvas');
  const spinErrText   = $('#spinErrorText');

  /* ─────────────────────────────────────────────
     STATE (your exact original)
     ───────────────────────────────────────────── */
  let segments     = [10, 20, 50, 100, 200, 500];
  let rot          = 0;
  let spinning     = false;
  let lastRotForTick = 0;
  let lastIndex    = -1;
  let pointerKick  = 0;
  let lastFrameTS  = 0;
  let audioCtx     = null;
  let toastTimer   = null;

  const colors = [
    '#ffd93d', '#ff9f43', '#ff6b6b', '#6BCBEB',
    '#95f9c3', '#b794f4', '#f6a6ff', '#ffd1a1'
  ];

  /* ─────────────────────────────────────────────
     PRIZE EMOJI HELPER (new)
     ───────────────────────────────────────────── */
  const PRIZE_EMOJIS = { 500:'💎', 200:'⭐', 100:'🥈', 50:'🎯', 20:'🎲', 10:'🍀' };

  function getEmoji(amount) {
    const keys = Object.keys(PRIZE_EMOJIS).map(Number).sort((a,b) => b-a);
    const match = keys.find(k => Number(amount) >= k);
    return PRIZE_EMOJIS[match] || '🍀';
  }

  function fmtMoney(n) {
    return '₦' + Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  /* ─────────────────────────────────────────────
     DPR / CANVAS FIT (your exact original)
     ───────────────────────────────────────────── */
  const DPR = Math.max(1, window.devicePixelRatio || 1);

  function fitCanvas() {
    const size = Math.min(520, Math.floor(window.innerWidth * 0.92));
    canvas.width  = Math.floor(size * DPR);
    canvas.height = Math.floor(size * DPR);
    canvas.style.width  = size + 'px';
    canvas.style.height = size + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  fitCanvas();
  window.addEventListener('resize', () => { fitCanvas(); drawWheel(rot); });

  /* ─────────────────────────────────────────────
     MATH HELPERS (your exact original)
     ───────────────────────────────────────────── */
  function normalize(a) {
    const t = a % (Math.PI * 2);
    return t < 0 ? t + Math.PI * 2 : t;
  }

  function currentIndexAt(rotRad) {
    const n   = segments.length;
    const arc = (Math.PI * 2) / n;
    const angleUnderPointer = normalize(-(rotRad + Math.PI / 2));
    return Math.floor(angleUnderPointer / arc) % n;
  }

  /* ─────────────────────────────────────────────
     AUDIO (your exact original)
     ───────────────────────────────────────────── */
  function initAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
  }

  function tickSound() {
    if (!audioCtx) return;
    try {
      const osc  = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'square';
      osc.frequency.value = 1800 + Math.random() * 300;
      gain.gain.value = 0.0008;
      osc.connect(gain).connect(audioCtx.destination);
      const t = audioCtx.currentTime;
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      osc.start(t);
      osc.stop(t + 0.06);
    } catch (_) {}
  }

  /* ─────────────────────────────────────────────
     DRAW WHEEL (your exact original)
     ───────────────────────────────────────────── */
  function drawWheel(rotationRad = 0) {
    const W  = canvas.width / DPR;
    const H  = canvas.height / DPR;
    const cx = W / 2, cy = H / 2;
    const r  = Math.min(W, H) / 2 - 14;
    const n  = segments.length;
    const arc = (Math.PI * 2) / n;

    ctx.clearRect(0, 0, W, H);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotationRad);

    for (let i = 0; i < n; i++) {
      const start = i * arc;
      const end   = start + arc;

      const grad = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      const base = colors[i % colors.length];
      grad.addColorStop(0,   'rgba(255,255,255,0.85)');
      grad.addColorStop(0.2, 'rgba(255,255,255,0.12)');
      grad.addColorStop(0.8, base);
      grad.addColorStop(1,   'rgba(0,0,0,0.08)');

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, start, end);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth   = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r, start, end);
      ctx.stroke();

      ctx.save();
      ctx.rotate(start + arc / 2);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#111';
      ctx.font = `bold ${Math.max(12, Math.floor(r / 10))}px Poppins, system-ui, sans-serif`;
      ctx.shadowColor = 'rgba(0,0,0,0.25)';
      ctx.shadowBlur  = 2;
      ctx.fillText('₦' + Number(segments[i]).toLocaleString(), r - 16, 6);
      ctx.restore();
    }

    // Center cap
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.16, 0, Math.PI * 2);
    const cap = ctx.createRadialGradient(0, 0, r * 0.02, 0, 0, r * 0.16);
    cap.addColorStop(0, '#ffffff');
    cap.addColorStop(1, '#ffd700');
    ctx.fillStyle   = cap;
    ctx.shadowColor = 'rgba(255,215,0,0.6)';
    ctx.shadowBlur  = 10;
    ctx.fill();
    ctx.restore();

    // Pointer with bounce (your exact original)
    const pointerTilt = pointerKick * (Math.PI / 24);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-pointerTilt);
    const tipY = -(r + 10);
    ctx.beginPath();
    ctx.moveTo(0, tipY);
    ctx.lineTo(-12, tipY - 28);
    ctx.lineTo(12,  tipY - 28);
    ctx.closePath();
    ctx.fillStyle   = '#ffd700';
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur  = 6;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, tipY - 22, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd700';
    ctx.fill();
    ctx.restore();

    // Motion glow (your exact original)
    const nowTS  = performance.now();
    const dt     = lastFrameTS ? (nowTS - lastFrameTS) : 16;
    const angVel = Math.abs(rotationRad - lastRotForTick) / (dt || 16);
    lastFrameTS  = nowTS;

    if (angVel > 0.01) {
      const glow = Math.min(0.25, angVel * 0.35);
      ctx.save();
      ctx.translate(cx, cy);
      const glowG = ctx.createRadialGradient(0, 0, r * 0.65, 0, 0, r);
      glowG.addColorStop(0, `rgba(255,255,255,${glow * 0.25})`);
      glowG.addColorStop(1, `rgba(255,215,0,${glow})`);
      ctx.globalCompositeOperation = 'lighter';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.lineWidth   = 10;
      ctx.strokeStyle = glowG;
      ctx.stroke();
      ctx.restore();
    }

    lastRotForTick = rotationRad;
  }

  /* ─────────────────────────────────────────────
     TOAST SYSTEM (new casino style)
     ───────────────────────────────────────────── */
  function showToast(type, title, message) {
    if (!toastEl) {
      // Fallback to Common.toast
      if (typeof Common !== 'undefined' && Common.toast) {
        Common.toast(`${title}: ${message}`);
      }
      return;
    }

    if (toastTimer) clearTimeout(toastTimer);

    const icons = {
      success: 'bi-check-circle-fill',
      error:   'bi-exclamation-circle-fill',
      warning: 'bi-exclamation-triangle-fill',
      info:    'bi-info-circle-fill'
    };

    toastEl.className = `toast-notification ${type}`;

    const iconEl  = toastEl.querySelector('.toast-icon i');
    const titleEl = toastEl.querySelector('.toast-title');
    const msgEl   = toastEl.querySelector('.toast-message');

    if (iconEl)  iconEl.className    = `bi ${icons[type] || icons.info}`;
    if (titleEl) titleEl.textContent = title;
    if (msgEl)   msgEl.textContent   = message;

    setTimeout(() => toastEl.classList.add('show'), 50);
    toastTimer = setTimeout(() => hideToast(), 5000);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
    if (toastTimer) clearTimeout(toastTimer);
  }

  window.hideToast = hideToast;

  /* ─────────────────────────────────────────────
     ERROR DISPLAY
     ─ Old JS used errorEl.textContent
     ─ New HTML uses .show class + #spinErrorText
     ───────────────────────────────────────────── */
  function showError(msg) {
    // Support both old (textContent) and new (.show class) patterns
    if (spinErrText) {
      spinErrText.textContent = msg;
      if (errorEl) errorEl.classList.add('show');
    } else if (errorEl) {
      errorEl.textContent = msg;
    }
    setTimeout(clearError, 5000);
  }

  function clearError() {
    if (spinErrText) {
      spinErrText.textContent = '';
      if (errorEl) errorEl.classList.remove('show');
    } else if (errorEl) {
      errorEl.textContent = '';
    }
  }

  /* ─────────────────────────────────────────────
     WIN OVERLAY (new casino)
     ───────────────────────────────────────────── */
  function showWinOverlay(amount) {
    if (!winOverlay) return;
    const emoji = getEmoji(amount);
    if (winTrophyEl)  winTrophyEl.textContent  = emoji;
    if (winAmountEl)  winAmountEl.textContent   = fmtMoney(amount);
    winOverlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => winOverlay.classList.add('show'), 300);
  }

  function hideWinOverlay() {
    if (!winOverlay) return;
    winOverlay.classList.remove('show');
    winOverlay.setAttribute('aria-hidden', 'true');
  }

  winCloseBtn?.addEventListener('click', hideWinOverlay);
  winOverlay?.addEventListener('click', (e) => {
    if (e.target === winOverlay) hideWinOverlay();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideWinOverlay();
  });

  /* ─────────────────────────────────────────────
     PROCESSING OVERLAY (new casino)
     ───────────────────────────────────────────── */
  function showProcessing() {
    if (processingEl) {
      processingEl.classList.add('show');
      processingEl.setAttribute('aria-hidden', 'false');
    }
  }

  function hideProcessing() {
    if (processingEl) {
      processingEl.classList.remove('show');
      processingEl.setAttribute('aria-hidden', 'true');
    }
  }

  /* ─────────────────────────────────────────────
     CONFETTI (new)
     ───────────────────────────────────────────── */
  function launchConfetti() {
    // Try Common first
    if (typeof Common !== 'undefined' && Common.confettiBurst) {
      Common.confettiBurst();
      return;
    }

    if (!confCanvas) return;

    confCanvas.width  = window.innerWidth;
    confCanvas.height = window.innerHeight;
    const cCtx    = confCanvas.getContext('2d');
    const palette = [
      '#ffd700', '#f59e0b', '#0ea5a0',
      '#22c55e', '#ef4444', '#a855f7',
      '#ffffff', '#3b82f6'
    ];

    const particles = Array.from({ length: 160 }, () => ({
      x:  Math.random() * confCanvas.width,
      y:  -20,
      w:  Math.random() * 14 + 4,
      h:  Math.random() * 6  + 2,
      c:  palette[Math.floor(Math.random() * palette.length)],
      vx: (Math.random() - 0.5) * 5,
      vy: Math.random() * 5 + 2,
      r:  Math.random() * 360,
      rs: (Math.random() - 0.5) * 10,
      o:  1
    }));

    let fN = 0; const maxF = 200;

    (function anim() {
      cCtx.clearRect(0, 0, confCanvas.width, confCanvas.height);
      particles.forEach(p => {
        p.x  += p.vx;
        p.y  += p.vy;
        p.vy += 0.1;
        p.r  += p.rs;
        p.o   = Math.max(0, 1 - fN / maxF);
        cCtx.save();
        cCtx.globalAlpha = p.o;
        cCtx.translate(p.x, p.y);
        cCtx.rotate(p.r * Math.PI / 180);
        cCtx.fillStyle = p.c;
        cCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        cCtx.restore();
      });
      fN++;
      if (fN < maxF) {
        requestAnimationFrame(anim);
      } else {
        cCtx.clearRect(0, 0, confCanvas.width, confCanvas.height);
      }
    })();
  }

  /* ─────────────────────────────────────────────
     LOAD STATUS (your exact original logic
     + new casino recent wins render)
     ───────────────────────────────────────────── */
  async function loadStatus() {
    try {
      const res  = await fetch('/spin/status', { credentials: 'include' });
      const data = await res.json();
      if (!data.success) throw 0;

      if (data.wheel?.segments?.length) {
        segments = data.wheel.segments.map(Number);
        const weights=data.wheel.weights||[],total=weights.reduce((n,w)=>n+Number(w),0),odds=document.querySelector('#prizeOdds');
        if(odds&&total>0&&weights.length===segments.length){odds.replaceChildren();segments.forEach((amount,i)=>{
          const card=document.createElement('div'),label=document.createElement('div'),pct=document.createElement('div');card.className='prize-tier';label.className='prize-amount';pct.className='prize-label';label.textContent='₦'+amount;pct.textContent=(weights[i]*100/total).toFixed(2)+'%';card.append(label,pct);odds.prepend(card);
        });}
      }

      document.dispatchEvent(new CustomEvent('spinquote',{detail:data.unitPrice}));
      // Update chances
      const cnt = data.chances ?? 0;
      chancesEl.textContent = cnt;

      // Enable spin button now we have real data
      spinBtn.disabled = cnt <= 0;

      // Recent wins - casino style
      recentWinsEl.innerHTML = '';
      const list = data.recent_wins || [];

      if (!list.length) {
        recentWinsEl.innerHTML = `
          <div class="empty-wins">
            <i class="bi bi-trophy"></i>
            <p>No wins yet — spin to be the first! 🎰</p>
          </div>
        `;
      } else {
        recentWinsEl.innerHTML = list.slice(0, 6).map(w => {
          const emoji   = getEmoji(w.amount);
          const amount  = fmtMoney(w.amount);
          const timeStr = w.created_at
            ? getTimeAgo(w.created_at)
            : '';

          return `
            <div class="win-item">
              <div class="win-icon">${emoji}</div>
              <div class="win-details">
                <div class="win-amount">${amount}</div>
                <div class="win-time">
                  <i class="bi bi-clock"></i> ${timeStr}
                </div>
              </div>
              <span class="win-badge">Won!</span>
            </div>
          `;
        }).join('');
      }

    } catch (_) {
      // Keep defaults silently
    } finally {
      drawWheel(rot);
    }
  }

  function getTimeAgo(dateStr) {
    if (!dateStr) return '';
    const diff  = Date.now() - new Date(dateStr).getTime();
    const mins  = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days  = Math.floor(diff / 86400000);
    if (mins  <  1) return 'Just now';
    if (mins  < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${days}d ago`;
  }

  /* ─────────────────────────────────────────────
     ANIMATE TO (your exact original)
     ─ Only change: show win overlay + toast
       instead of Common.toast only
     ───────────────────────────────────────────── */
  function animateTo(targetIndex, prize, chancesLeft) {
    const n   = segments.length;
    const arc = (Math.PI * 2) / n;

    const targetCenter = targetIndex * arc + arc / 2;
    const desiredFinal = -Math.PI / 2 - targetCenter;

    const spins  = 5 + Math.floor(Math.random() * 2);
    const jitter = (Math.random() - 0.5) * (arc * 0.5);
    const finalRot = desiredFinal + spins * Math.PI * 2 + jitter;

    const startRot = rot;
    let delta = finalRot - startRot;
    while (delta < Math.PI * 4) delta += Math.PI * 2;

    const duration = 5600 + Math.floor(Math.random() * 900);
    const start    = performance.now();

    spinning = true;
    spinBtn.disabled = true;
    lastIndex = currentIndexAt(rot);

    function easeInOutCubic(t) {
      return t < 0.5
        ? 4 * t * t * t
        : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    (function frame(now) {
      const t     = Math.min(1, (now - start) / duration);
      const eased = easeInOutCubic(t);
      rot         = startRot + delta * eased;

      const idx = currentIndexAt(rot);
      if (idx !== lastIndex) {
        lastIndex   = idx;
        pointerKick = 1;
        tickSound();
      }
      pointerKick *= 0.9;

      drawWheel(rot);

      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        // ── Animation complete ──
        spinning = false;
        rot      = normalize(rot);

        const newChances = chancesLeft ?? (Number(chancesEl.textContent) - 1);
        chancesEl.textContent = Math.max(0, newChances);
        spinBtn.disabled      = newChances <= 0;

        // Casino win overlay (NEW)
        showWinOverlay(prize);

        // Confetti
        launchConfetti();

        // Toast
        showToast(
          'success',
          '🎉 You Won!',
          `${fmtMoney(prize)} has been added to your wallet!`
        );

        // Reload wallet & status
        Common.loadDashboardPieces();
        loadStatus();
      }
    })(performance.now());
  }

  /* ─────────────────────────────────────────────
     SPIN (your exact original + new UI)
     ───────────────────────────────────────────── */
  async function spin() {
    if (spinning) return;

    clearError();
    initAudio();

    // Show processing overlay
    showProcessing();
    spinBtn.disabled = true;

    try {
      const res  = await fetch('/spin/spin', {headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:crypto.randomUUID()}),
        method:      'POST',
        credentials: 'include'
      });
      const data = await res.json();

      hideProcessing();

      if (!res.ok || !data.success) {
        spinBtn.disabled = Number(chancesEl.textContent) <= 0;
        const msg = data?.msg === 'no_chances_left'
          ? 'No spins left. Buy more below!'
          : (data?.msg || 'Unable to spin. Try again.');
        showError(msg);
        showToast('warning', 'Spin Failed', msg);
        return;
      }

      const targetIndex = Number(data.segmentIndex);
      const prize       = Number(data.prize);
      animateTo(targetIndex, prize, data.chances_left);

    } catch (_) {
      hideProcessing();
      spinBtn.disabled = false;
      showError('Network error. Try again.');
      showToast('error', 'Network Error', 'Please check your connection.');
    }
  }

  spinBtn.addEventListener('click', spin);

  /* ─────────────────────────────────────────────
     INITIAL LOAD
     ───────────────────────────────────────────── */
  drawWheel(rot); // draw immediately with fallback segments
  await loadStatus();

});

/* ═══════════════════════════════════════════════════════════════════════
   BUY SPINS (your exact original + qty buttons)
   ═══════════════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {

  const buyBtn       = document.getElementById('buySpinBtn');
  const buyQtyInput  = document.getElementById('buyQuantity');
  const chancesDisplay = document.getElementById('chances');
  const buyMsg       = document.getElementById('buySpinMessage');
  const buyBtnText   = document.getElementById('buyBtnText');
  const qtyMinus     = document.getElementById('qtyMinus');
  const qtyPlus      = document.getElementById('qtyPlus');
  const spinBtn      = document.getElementById('spinBtn');

  if (!buyBtn) return;

  let rate,requestId;
  buyBtn.disabled=true;
  document.addEventListener('spinquote',e=>{rate=Number(e.detail);buyBtn.disabled=!(rate>0);updateBuyText();});
  /* Update button text */
  function updateBuyText() {
    const qty = parseInt(buyQtyInput?.value || 1);
    const valid = Math.max(1, Math.min(10, qty));
    if(rate>0)document.getElementById('spinCost').textContent=`₦${rate} per spin · ₦${(rate*valid).toFixed(2)} total `;
    if (document.getElementById('buyBtnText')) {
      document.getElementById('buyBtnText').textContent = `Buy ${valid} Spin${valid !== 1 ? 's' : ''}`;
    }
  }

  /* Qty controls */
  qtyMinus?.addEventListener('click', () => {
    buyQtyInput.value = Math.max(1, parseInt(buyQtyInput.value || 1) - 1);
    updateBuyText();
  });

  qtyPlus?.addEventListener('click', () => {
    buyQtyInput.value = Math.min(10, parseInt(buyQtyInput.value || 1) + 1);
    updateBuyText();
  });

  buyQtyInput?.addEventListener('input', () => {
    const v = parseInt(buyQtyInput.value || 1);
    buyQtyInput.value = Math.max(1, Math.min(10, v));
    updateBuyText();
  });

  /* Buy spins click (your exact original logic) */
  buyBtn.addEventListener('click', async () => {
    const quantity = Number(buyQtyInput.value);
    if (quantity < 1) return;

    // Save button state
    const origHTML   = buyBtn.innerHTML;
    buyBtn.disabled  = true;
    buyBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Processing...';

    if (buyMsg) {
      buyMsg.textContent = '';
      buyMsg.className   = '';
    }

    try {
      const res  = await Atlas.checkout('/spin/buy', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({quantity,pin:document.getElementById('purchasePin').value,unitPrice:rate,requestId:(requestId ||= crypto.randomUUID())})
      });
      const data = await res.json();

      if(res.status===202||res.status>=500){document.getElementById('purchasePin').value='';Atlas.payment(res,data);return;}
      if (res.ok&&data.success===true) {
        requestId=null;document.getElementById('purchasePin').value='';
        const newChances = data.chances;

        // Update chances display
        if (chancesDisplay) chancesDisplay.textContent = newChances;

        // Enable spin button if now has chances
        if (spinBtn) spinBtn.disabled = newChances <= 0;

        // Success message
        if (buyMsg) {
          buyMsg.classList.add('spin-message');
          buyMsg.innerHTML = `
            <i class="bi bi-check-circle-fill" data-ui="sf918b2a5"></i>
            <span data-ui="sf918b2a5">
              Purchased ${quantity} spin${quantity > 1 ? 's' : ''} successfully!
              You now have ${newChances} spin${newChances !== 1 ? 's' : ''}.
            </span>
          `;

          setTimeout(() => {
            if (buyMsg) buyMsg.innerHTML = '';
          }, 6000);
        }

      } else {
        // Error message
        if (buyMsg) {
          buyMsg.classList.add('spin-message');
          buyMsg.innerHTML = `
            <i class="bi bi-exclamation-circle-fill" data-ui="s48f44ffa"></i>
            <span data-ui="s48f44ffa">${data.msg || 'Purchase failed'}</span>
          `;
        }
      }

    } catch (err) {
      console.error('Buy spin error:', err);
      if (buyMsg) {
        buyMsg.classList.add('spin-message');
        buyMsg.innerHTML = `
          <i class="bi bi-exclamation-circle-fill" data-ui="s48f44ffa"></i>
          <span data-ui="s48f44ffa">Error purchasing spins. Please try again.</span>
        `;
      }
    } finally {
      buyBtn.disabled  = false;
      buyBtn.innerHTML = origHTML;
      updateBuyText();
    }
  });

  updateBuyText();
});
