
/* ═══════════════════════════════════════════════════════════════════
   /js/support.js - UPDATED SS FASHION
   Enhanced with form submission, better toast, animations
   ═══════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {

  // ========================================
  // INITIALIZATION
  // ========================================

  if (typeof Common !== 'undefined') {
    Common.greet();
    await Common.loadOffcanvas();
    await Common.loadDashboardPieces();
  }

  // ========================================
  // CONSTANTS
  // ========================================

  let WHATSAPP_INTL = '2348156108288';
  let TELEGRAM_HANDLE = 'iacafevtu1';
  let EMAIL_ADDR = 'iaworld.ng@gmail.com';
  fetch('/api/support/address',{cache:'no-store'}).then(r=>r.json()).then(({address,whatsapp,telegram,hours})=>{
    if(whatsapp){WHATSAPP_INTL=whatsapp;document.getElementById('publicWA').textContent='+'+whatsapp}
    if(telegram){TELEGRAM_HANDLE=telegram;document.getElementById('publicTG').textContent='@'+telegram}
    if(hours)document.querySelector('.section-subtitle').textContent=hours;
    if(typeof address!=='string'||!/^[-_.+a-z0-9]+@[-.a-z0-9]+$/i.test(address))return;
    EMAIL_ADDR=address;document.getElementById('publicSupportAddress').textContent=address;
    document.getElementById('btnEmail').href='mailto:'+address+'?subject=IA%20Caf%C3%A9%20Support%20Request';
  }).catch(()=>{});

  // ========================================
  // HELPERS
  // ========================================

  const $ = (s, r = document) => r.querySelector(s);
  const money = n => '₦' + Number(n || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  // ========================================
  // TOAST NOTIFICATION (UPDATED)
  // ========================================

  const toastEl = $('#toast');
  let toastTimeout;

  function showToast(type, title, message) {
    if (!toastEl) {
      // Fallback to Common.toast if available
      if (typeof Common !== 'undefined' && Common.toast) {
        Common.toast(message || title);
      }
      return;
    }

    // Clear existing timeout
    if (toastTimeout) clearTimeout(toastTimeout);

    // Icon mapping
    const icons = {
      success: 'bi-check-circle-fill',
      error: 'bi-exclamation-circle-fill',
      info: 'bi-info-circle-fill',
      warning: 'bi-exclamation-triangle-fill'
    };

    // Update classes
    toastEl.className = `toast-notification ${type}`;

    // Update icon
    const toastIcon = toastEl.querySelector('.toast-icon');
    if (toastIcon) {
      toastIcon.className = `bi ${icons[type] || icons.info} toast-icon`;
    }

    // Update content
    const toastTitle = toastEl.querySelector('.toast-title');
    const toastMessage = toastEl.querySelector('.toast-message');

    if (toastTitle) toastTitle.textContent = title;
    if (toastMessage) toastMessage.textContent = message || '';

    // Show toast
    toastEl.classList.add('show');

    // Auto-hide after 4 seconds
    toastTimeout = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 4000);
  }

  // Simple toast for quick messages
  function toast(message, type = 'success') {
    const titles = {
      success: 'Success!',
      error: 'Error',
      info: 'Info',
      warning: 'Warning'
    };
    showToast(type, titles[type], message);
  }

  // ========================================
  // LOAD USER DATA
  // ========================================

  let USER = {
    uid: '',
    full_name: '',
    email: '',
    phone: '',
    balance: 0
  };

  try {
    const response = await fetch('/api/dashboard', { credentials: 'include' });
    const data = await response.json();

    if (response.ok && data.success) {
      USER = {
        uid: data.user.uid,
        full_name: data.user.full_name,
        email: data.user.email,
        phone: data.user.phone,
        balance: data.user.balance
      };

      // Pre-fill contact form if user is logged in
      const contactName = $('#contactName');
      const contactEmail = $('#contactEmail');
      const contactUID = $('#contactUID');

      if (contactName && USER.full_name) contactName.value = USER.full_name;
      if (contactEmail && USER.email) contactEmail.value = USER.email;
      if (contactUID && USER.uid) contactUID.value = USER.uid;
    }
  } catch (err) {
    console.error('Failed to load user data:', err);
  }

  // ========================================
  // BUILD SUPPORT MESSAGE
  // ========================================

  function buildSupportMessage() {
    const lines = [
      'Hello IA Café Support Team 👋',
      '',
      'I need assistance with my account.',
      '',
      '📋 *Account Details:*',
      `• UID: ${USER.uid || 'Guest User'}`,
      `• Name: ${USER.full_name || 'Guest'}`,
      `• Email: ${USER.email || 'N/A'}`,
      `• Phone: ${USER.phone || 'N/A'}`,
      `• Balance: ${money(USER.balance)}`,
      '',
      '❓ *Issue/Request:*',
      '(Please describe your problem here)',
      '',
      'Thank you for your support! 🙏'
    ];
    return lines.join('\n');
  }

  // ========================================
  // COPY BUTTONS
  // ========================================

  $('#btnCopyWA')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText('08156108288');
      toast('WhatsApp number copied to clipboard!', 'success');
    } catch (err) {
      toast('Failed to copy. Please copy manually.', 'error');
    }
  });

  $('#btnCopyTG')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText('@' + TELEGRAM_HANDLE);
      toast('Telegram handle copied to clipboard!', 'success');
    } catch (err) {
      toast('Failed to copy. Please copy manually.', 'error');
    }
  });

  $('#btnCopyMail')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(EMAIL_ADDR);
      toast('Email address copied to clipboard!', 'success');
    } catch (err) {
      toast('Failed to copy. Please copy manually.', 'error');
    }
  });

  // Copy UID from offcanvas (delegated event)
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uidElement = document.getElementById('userUIDDrawer');
      const uid = uidElement?.textContent?.trim() || '';

      if (!uid || uid === '...') {
        toast('UID not available yet', 'warning');
        return;
      }

      try {
        await navigator.clipboard.writeText(uid);
        toast('UID copied to clipboard!', 'success');
      } catch (err) {
        toast('Failed to copy UID', 'error');
      }
    }
  });

  // ========================================
  // WHATSAPP CHAT
  // ========================================

  $('#btnWhatsApp')?.addEventListener('click', () => {
    const msg = buildSupportMessage();
    const url = `https://wa.me/${WHATSAPP_INTL}?text=${encodeURIComponent(msg)}`;

    try {
      window.open(url, '_blank', 'noopener,noreferrer');
      toast('Opening WhatsApp...', 'info');
    } catch (err) {
      console.error('WhatsApp error:', err);
      toast('Could not open WhatsApp', 'error');
    }
  });

  // ========================================
  // TELEGRAM CHAT
  // ========================================

  $('#btnTelegram')?.addEventListener('click', () => {
    const msg = buildSupportMessage();
    const encoded = encodeURIComponent(msg);

    // Try deep link first (for mobile apps)
    const deepLink = `tg://resolve?domain=${TELEGRAM_HANDLE}&text=${encoded}`;

    // Fallback to web version
    const webLink = `https://t.me/${TELEGRAM_HANDLE}?text=${encoded}`;

    try {
      // Try to open deep link (will fail silently if app not installed)
      window.location.href = deepLink;

      // Fallback to web after short delay
      setTimeout(() => {
        window.open(webLink, '_blank', 'noopener,noreferrer');
      }, 500);

      toast('Opening Telegram...', 'info');
    } catch (err) {
      console.error('Telegram error:', err);
      // Direct fallback
      window.open(webLink, '_blank', 'noopener,noreferrer');
    }
  });

  // ========================================
  // EMAIL BUTTON (already has href, just add toast)
  // ========================================

  $('#btnEmail')?.addEventListener('click', () => {
    toast('Opening your email client...', 'info');
  });

  // ========================================
  // CONTACT FORM SUBMISSION
  // ========================================

  const contactForm = $('#contactForm');
  const submitBtn = $('#submitContactForm');
  const submitBtnText = $('#submitBtnText');

  if (contactForm) {
    contactForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      // Get form values
      const name = $('#contactName')?.value?.trim();
      const email = $('#contactEmail')?.value?.trim();
      const uid = $('#contactUID')?.value?.trim();
      const subject = $('#contactSubject')?.value?.trim();
      const message = $('#contactMessage')?.value?.trim();

      // Validate
      if (!name || !email || !subject || !message) {
        toast('Please fill in all required fields', 'error');
        return;
      }

      // Email validation
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        toast('Please enter a valid email address', 'error');
        return;
      }

      // Disable button and show loading
      submitBtn.disabled = true;
      const originalText = submitBtnText.textContent;
      submitBtnText.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Sending...';

      try {
        // Send to backend (you'll need to create this endpoint)
        const response = await fetch('/api/support/contact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            name,
            email,
            uid: uid || null,
            subject,
            message
          })
        });

        const data = await response.json();

        if (response.ok && data.success) {
          showToast('success', 'Message submitted', 'Accepted for delivery to support.');

          // Reset form
          contactForm.reset();

          // Scroll to top
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          throw new Error(data.message || 'Failed to send message');
        }

      } catch (err) {
        showToast('error','Delivery not confirmed','Your message is still here. Check before retrying or use another support channel.');
      } finally {
        submitBtn.disabled = false;
        submitBtnText.textContent = originalText;
      }
    });
  }

  // ========================================
  // GREETING UPDATE
  // ========================================

  function updateGreeting() {
    const hour = new Date().getHours();
    let greeting;

    if (hour < 12) greeting = 'Good morning';
    else if (hour < 17) greeting = 'Good afternoon';
    else greeting = 'Good evening';

    const greetingEl = document.getElementById('greetingText');
    if (greetingEl) greetingEl.textContent = greeting + '!';
  }

  updateGreeting();

  // ========================================
  // SMOOTH SCROLL FOR ANCHOR LINKS
  // ========================================

  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
      e.preventDefault();
      const target = document.querySelector(this.getAttribute('href'));
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  // ========================================
  // ACCESSIBILITY: KEYBOARD SUPPORT FOR CARDS
  // ========================================

  document.querySelectorAll('.contact-card').forEach(card => {
    card.setAttribute('tabindex', '0');
    card.addEventListener('keypress', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const primaryBtn = card.querySelector('.btn-contact.primary');
        if (primaryBtn) primaryBtn.click();
      }
    });
  });

  console.log('✅ Support page initialized');
});
