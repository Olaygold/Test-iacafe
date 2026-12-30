document.addEventListener('DOMContentLoaded', () => {
  // Typed/rotating headline
  const lines = [
    'Cheap Data, Airtime Discounts & Bills — plus a powerful VTU API.',
    'The dashboard you’ll enjoy using every day — speedy & secure.',
    'Spin & Win, Refer & Earn — and developer‑friendly VTU API.'
  ];
  let idx = 0;
  const typed = document.getElementById('typedHeadline');
  function swapLine() {
    if (!typed) return;
    typed.style.opacity = 0.5;
    typed.textContent = lines[idx];
    idx = (idx + 1) % lines.length;
    setTimeout(() => (typed.style.opacity = 1), 150);
  }
  setInterval(swapLine, 4200);

  // Scroll reveal
  const reveals = document.querySelectorAll('.reveal');
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('in'); });
  }, { threshold: 0.12 });
  reveals.forEach(el => io.observe(el));

  // Animated counters on view
  function animateNumber(el, target, prefix = '', duration = 1400) {
    const startTime = performance.now();
    function tick(now) {
      const p = Math.min((now - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = Math.floor(eased * target);
      el.textContent = prefix ? prefix + val.toLocaleString() : val.toLocaleString();
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  const statOrders = document.getElementById('statOrders');
  const statSavings = document.getElementById('statSavings');
  const statsIO = new IntersectionObserver((entries, obs) => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      animateNumber(statOrders, 245700);
      animateNumber(statSavings, 12340000, '₦');
      obs.disconnect();
    });
  }, { threshold: 0.3 });
  if (statOrders && statSavings) statsIO.observe(statOrders);

  // Parallax blobs
  const b1 = document.querySelector('.blob');
  const b2 = document.querySelector('.blob2');
  window.addEventListener('scroll', () => {
    const y = window.scrollY || 0;
    if (b1) b1.style.transform = `translateY(${y * 0.06}px)`;
    if (b2) b2.style.transform = `translateY(${-y * 0.04}px)`;
  });

  // Testimonials auto-scroll
  const tWrap = document.getElementById('testimonials');
  if (tWrap) {
    let dir = 1;
    setInterval(() => {
      if (tWrap.scrollLeft + tWrap.clientWidth >= tWrap.scrollWidth) dir = -1;
      if (tWrap.scrollLeft <= 0) dir = 1;
      tWrap.scrollBy({ left: dir * 2, behavior: 'smooth' });
    }, 30);
  }

  // Hydrate API sample $BASE
  const base = window.location.origin + '/devapi/v1';
  document.querySelectorAll('.code-sample').forEach(p => {
    p.textContent = p.textContent.replaceAll('$BASE', base);
  });

  // Year
  const y = document.getElementById('y');
  if (y) y.textContent = new Date().getFullYear();
});
