
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * IA CAFÉ VTU - AUTH.JS (UPDATED FOR NEW HTML)
 * Professional Authentication Module
 * Version: 3.0.0 - SS Fashion
 * ═══════════════════════════════════════════════════════════════════════════
 */

(() => {
  'use strict';

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 1: CONFIGURATION
     ═══════════════════════════════════════════════════════════════════════ */

  const CONFIG = {
    DEBUG: false,
    TOAST_DURATION: 5000,
    TOAST_ERROR_DURATION: 7000,
    VALIDATION_DELAY: 300,
    ANIMATION_DURATION: 450,
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 2: UTILITY FUNCTIONS
     ═══════════════════════════════════════════════════════════════════════ */

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const escapeHtml = (text) => {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  };

  const debounce = (fn, delay) => {
    let timeout;
    return (...args) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => fn(...args), delay);
    };
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 3: LOGGER
     ═══════════════════════════════════════════════════════════════════════ */

  const Logger = {
    info(msg, data = null) {
      if (!CONFIG.DEBUG) return;
      console.log(`%c[IA Café] %c[INFO] %c${msg}`, 'color:#0ea5a0;font-weight:bold', 'color:#3b82f6;font-weight:bold', 'color:inherit', data || '');
    },
    success(msg, data = null) {
      if (!CONFIG.DEBUG) return;
      console.log(`%c[IA Café] %c[OK] %c${msg}`, 'color:#0ea5a0;font-weight:bold', 'color:#10b981;font-weight:bold', 'color:inherit', data || '');
    },
    warn(msg, data = null) {
      console.warn(`%c[IA Café] %c[WARN] %c${msg}`, 'color:#0ea5a0;font-weight:bold', 'color:#f59e0b;font-weight:bold', 'color:inherit', data || '');
    },
    error(msg, err = null) {
      console.error(`%c[IA Café] %c[ERROR] %c${msg}`, 'color:#0ea5a0;font-weight:bold', 'color:#ef4444;font-weight:bold', 'color:inherit');
      if (err) console.error(err);
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 4: TOAST NOTIFICATION
     ═══════════════════════════════════════════════════════════════════════ */

  const Toast = {
    container: null,

    init() {
      this.container = $('#toastContainer');
      if (!this.container) {
        this.container = document.createElement('div');
        this.container.id = 'toastContainer';
        this.container.setAttribute('aria-live', 'polite');
        Object.assign(this.container.style, {
          position: 'fixed', top: '24px', right: '24px',
          zIndex: '9999', display: 'flex', flexDirection: 'column',
          gap: '12px', pointerEvents: 'none', maxWidth: 'calc(100vw - 48px)'
        });
        document.body.appendChild(this.container);
      }
    },

    show(type, title, message, duration = CONFIG.TOAST_DURATION) {
      if (!this.container) this.init();

      const icons = {
        success: 'bi-check-circle-fill',
        error: 'bi-exclamation-circle-fill',
        warning: 'bi-exclamation-triangle-fill',
        info: 'bi-info-circle-fill'
      };

      const colors = {
        success: { bg: 'linear-gradient(135deg,#065f46,#047857)', border: '#10b981' },
        error: { bg: 'linear-gradient(135deg,#991b1b,#dc2626)', border: '#ef4444' },
        warning: { bg: 'linear-gradient(135deg,#92400e,#d97706)', border: '#f59e0b' },
        info: { bg: 'linear-gradient(135deg,#1e40af,#3b82f6)', border: '#60a5fa' }
      };

      const c = colors[type] || colors.info;
      const toast = document.createElement('div');
      toast.innerHTML = `
        <i class="bi ${icons[type] || icons.info}" style="font-size:1.4rem;flex-shrink:0"></i>
        <div style="flex:1;min-width:0">
          <div style="font-weight:700;margin-bottom:2px">${escapeHtml(title)}</div>
          <div style="font-size:0.88rem;opacity:0.95">${escapeHtml(message)}</div>
        </div>
        <button style="background:rgba(255,255,255,0.15);border:none;color:#fff;width:28px;height:28px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0" aria-label="Close">
          <i class="bi bi-x-lg" style="font-size:0.8rem"></i>
        </button>
      `;

      Object.assign(toast.style, {
        display: 'flex', alignItems: 'center', gap: '14px',
        padding: '18px 20px', background: c.bg,
        border: `1px solid ${c.border}`,
        borderRadius: '16px', color: '#fff',
        boxShadow: '0 20px 50px rgba(0,0,0,0.4)',
        pointerEvents: 'auto', maxWidth: '420px', width: '100%',
        transform: 'translateX(120%)', opacity: '0',
        transition: 'all 0.4s cubic-bezier(0.22,1,0.36,1)'
      });

      this.container.appendChild(toast);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          toast.style.transform = 'translateX(0)';
          toast.style.opacity = '1';
        });
      });

      const dismiss = () => {
        toast.style.transform = 'translateX(120%)';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 400);
      };

      const timer = setTimeout(dismiss, duration);

      toast.querySelector('button').addEventListener('click', () => {
        clearTimeout(timer);
        dismiss();
      });

      return toast;
    },

    success(title, msg) { return this.show('success', title, msg); },
    error(title, msg) { return this.show('error', title, msg, CONFIG.TOAST_ERROR_DURATION); },
    warning(title, msg) { return this.show('warning', title, msg); },
    info(title, msg) { return this.show('info', title, msg); }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 5: FORM VALIDATION
     ═══════════════════════════════════════════════════════════════════════ */

  const Validator = {
    rules: {
      email: {
        required: true,
        pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
        messages: { required: 'Email address is required', pattern: 'Please enter a valid email' }
      },
      password: {
        required: true,
        minLength: 6,
        messages: { required: 'Password is required', minLength: 'Minimum 6 characters required' }
      },
      fullName: {
        required: true,
        minLength: 3,
        messages: { required: 'Full name is required', minLength: 'Name must be at least 3 characters' }
      },
      phone: {
        required: true,
        pattern: /^[0-9]{10,11}$/,
        messages: { required: 'Phone number is required', pattern: 'Enter a valid 10-11 digit number' }
      }
    },

    validate(fieldName, value) {
      const rule = this.rules[fieldName];
      if (!rule) return { valid: true };

      const v = (value || '').trim();

      if (rule.required && !v) {
        return { valid: false, message: rule.messages.required };
      }

      if (!v) return { valid: true };

      if (rule.pattern && !rule.pattern.test(v)) {
        return { valid: false, message: rule.messages.pattern };
      }

      if (rule.minLength && v.length < rule.minLength) {
        return { valid: false, message: rule.messages.minLength };
      }

      return { valid: true };
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 6: FIELD ERROR HANDLING (NEW HTML STRUCTURE)
     ═══════════════════════════════════════════════════════════════════════ */

  const FieldUI = {
    showError(groupEl, message) {
      if (!groupEl) return;
      groupEl.classList.add('error');
      const span = groupEl.querySelector('.error-message span');
      if (span) span.textContent = message;
    },

    clearError(groupEl) {
      if (!groupEl) return;
      groupEl.classList.remove('error');
    },

    clearAll(groups) {
      groups.forEach(g => this.clearError(g));
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 7: LOGIN FORM HANDLER
     ═══════════════════════════════════════════════════════════════════════ */

  const LoginForm = {
    init() {
      const form = $('#loginForm');
      if (!form) return;

      const emailInput = $('#email');
      const passwordInput = $('#password');
      const emailGroup = $('#emailGroup');
      const passwordGroup = $('#passwordGroup');
      const submitBtn = $('#submitBtn');

      // Real-time clear errors on input
      emailInput?.addEventListener('input', () => FieldUI.clearError(emailGroup));
      passwordInput?.addEventListener('input', () => FieldUI.clearError(passwordGroup));

      // Blur validation
      emailInput?.addEventListener('blur', () => {
        if (emailInput.value) {
          const r = Validator.validate('email', emailInput.value);
          if (!r.valid) FieldUI.showError(emailGroup, r.message);
        }
      });

      // Form submission
      form.addEventListener('submit', (e) => {
        FieldUI.clearAll([emailGroup, passwordGroup]);

        let hasError = false;

        const emailResult = Validator.validate('email', emailInput?.value);
        if (!emailResult.valid) {
          e.preventDefault();
          FieldUI.showError(emailGroup, emailResult.message);
          emailInput?.focus();
          hasError = true;
        }

        const pwdResult = Validator.validate('password', passwordInput?.value);
        if (!pwdResult.valid) {
          e.preventDefault();
          FieldUI.showError(passwordGroup, pwdResult.message);
          if (!hasError) passwordInput?.focus();
          hasError = true;
        }

        if (hasError) return;

        // Show loading
        if (submitBtn) {
          submitBtn.classList.add('loading');
          submitBtn.disabled = true;
        }

        Logger.info('Login form submitted');
        // Form will submit normally to server
      });

      Logger.info('Login form initialized');
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 8: REGISTER FORM HANDLER
     ═══════════════════════════════════════════════════════════════════════ */

  const RegisterForm = {
    init() {
      const form = $('#registerForm');
      if (!form) return;

      const fields = {
        fullName: { input: $('#fullName'), group: $('#nameGroup') },
        email: { input: $('#email'), group: $('#emailGroup') },
        phone: { input: $('#phone'), group: $('#phoneGroup') },
        password: { input: $('#password'), group: $('#passwordGroup') }
      };

      const termsInput = $('#terms');
      const submitBtn = $('#submitBtn');

      // Real-time clear errors
      Object.values(fields).forEach(({ input, group }) => {
        input?.addEventListener('input', () => FieldUI.clearError(group));
      });

      // Phone: digits only
      fields.phone.input?.addEventListener('input', (e) => {
        e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11);
      });

      // Form submission
      form.addEventListener('submit', (e) => {
        const groups = Object.values(fields).map(f => f.group);
        FieldUI.clearAll(groups);

        let hasError = false;
        let firstErrorInput = null;

        // Validate each field
        Object.entries(fields).forEach(([name, { input, group }]) => {
          if (!input) return;
          const result = Validator.validate(name, input.value);
          if (!result.valid) {
            FieldUI.showError(group, result.message);
            if (!firstErrorInput) firstErrorInput = input;
            hasError = true;
          }
        });

        // Check terms
        if (!termsInput?.checked) {
          Toast.error('Terms Required', 'Please agree to the Terms & Conditions');
          hasError = true;
        }

        if (hasError) {
          e.preventDefault();
          firstErrorInput?.focus();
          return;
        }

        // Show loading
        if (submitBtn) {
          submitBtn.classList.add('loading');
          submitBtn.disabled = true;
        }

        Logger.info('Register form submitted');
        // Form submits normally
      });

      // Referral code
      this.handleReferral();

      Logger.info('Register form initialized');
    },

    handleReferral() {
      try {
        const ref = new URLSearchParams(location.search).get('ref');
        const refField = $('#refField');
        const refCode = $('#refCode');
        const refInput = $('#refInput');

        if (ref && ref.trim() && refField) {
          refField.classList.add('show');
          if (refCode) refCode.textContent = ref.trim();
          if (refInput) refInput.value = ref.trim();
          Logger.info('Referral captured', { ref });
        }
      } catch (err) {
        Logger.error('Referral error', err);
      }
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 9: PASSWORD TOGGLE
     ═══════════════════════════════════════════════════════════════════════ */

  const PasswordToggle = {
    init() {
      const toggle = $('#togglePassword') || $('#togglePwd');
      const password = $('#password');

      if (!toggle || !password) return;

      toggle.addEventListener('click', () => {
        const isPassword = password.type === 'password';
        password.type = isPassword ? 'text' : 'password';

        const icon = toggle.querySelector('i');
        if (icon) {
          icon.className = `bi bi-eye${isPassword ? '-slash' : ''}`;
        }

        toggle.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
      });

      Logger.info('Password toggle ready');
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 10: URL PARAM HANDLER
     ═══════════════════════════════════════════════════════════════════════ */

  const URLParams = {
    init() {
      try {
        const params = new URLSearchParams(location.search);
        const error = params.get('error');
        const success = params.get('success');

        if (error) {
          Toast.error('Error', decodeURIComponent(error));
          this.shakeCard();
        }

        if (success) {
          Toast.success('Success!', decodeURIComponent(success));
        }

        // Clean URL
        if (error || success) {
          const clean = location.pathname + location.hash;
          history.replaceState({}, '', clean);
        }
      } catch (err) {
        Logger.error('URL params error', err);
      }
    },

    shakeCard() {
      if (prefersReducedMotion) return;

      const card = $('.login-card') || $('.register-card');
      if (!card) return;

      card.animate([
        { transform: 'translateX(0)' },
        { transform: 'translateX(-8px)' },
        { transform: 'translateX(8px)' },
        { transform: 'translateX(-4px)' },
        { transform: 'translateX(4px)' },
        { transform: 'translateX(0)' }
      ], { duration: 400, easing: 'ease-in-out' });
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 11: MOBILE MENU
     ═══════════════════════════════════════════════════════════════════════ */

  const MobileMenu = {
    init() {
      const btn = $('#mobileMenuBtn');
      const menu = $('#mobileMenu');
      const close = $('#mobileMenuClose');

      if (!btn || !menu) return;

      btn.addEventListener('click', () => {
        menu.classList.add('open');
        document.body.style.overflow = 'hidden';
      });

      close?.addEventListener('click', () => {
        menu.classList.remove('open');
        document.body.style.overflow = '';
      });

      // Close on ESC
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menu.classList.contains('open')) {
          menu.classList.remove('open');
          document.body.style.overflow = '';
        }
      });

      Logger.info('Mobile menu ready');
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 12: HEADER SCROLL EFFECT
     ═══════════════════════════════════════════════════════════════════════ */

  const HeaderScroll = {
    init() {
      const header = $('#header');
      if (!header) return;

      window.addEventListener('scroll', () => {
        header.classList.toggle('scrolled', window.scrollY > 20);
      }, { passive: true });
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 13: SOCIAL LOGIN PLACEHOLDERS
     ═══════════════════════════════════════════════════════════════════════ */

  const SocialLogin = {
    init() {
      $('#googleLogin')?.addEventListener('click', () => {
        Toast.info('Coming Soon', 'Google login will be available soon!');
      });

      $('#appleLogin')?.addEventListener('click', () => {
        Toast.info('Coming Soon', 'Apple login will be available soon!');
      });

      $('#googleSignup')?.addEventListener('click', () => {
        Toast.info('Coming Soon', 'Google signup will be available soon!');
      });

      $('#appleSignup')?.addEventListener('click', () => {
        Toast.info('Coming Soon', 'Apple signup will be available soon!');
      });
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 14: PASSWORD STRENGTH (Register Only)
     ═══════════════════════════════════════════════════════════════════════ */

  const PasswordStrength = {
    init() {
      const pwd = $('#password');
      const bar = $('#strengthBar');
      const text = $('#strengthText');

      if (!pwd || !bar || !text) return;

      pwd.addEventListener('input', () => {
        const v = pwd.value;
        const segs = bar.querySelectorAll('.strength-segment');

        let score = 0;
        if (v.length >= 6) score++;
        if (v.length >= 8) score++;
        if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
        if (/\d/.test(v)) score++;
        if (/[^A-Za-z0-9]/.test(v)) score++;
        score = Math.min(4, score);

        const labels = ['', 'Weak', 'Fair', 'Good', 'Strong'];
        const classes = ['', 'weak', 'medium', 'medium', 'strong'];

        segs.forEach((s, i) => {
          s.className = 'strength-segment';
          if (i < score) s.classList.add(classes[score]);
        });

        text.textContent = v ? labels[score] : '';
        text.className = `strength-text ${classes[score]}`;
      });

      Logger.info('Password strength meter ready');
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 15: INITIALIZATION
     ═══════════════════════════════════════════════════════════════════════ */

  const App = {
    init() {
      Logger.info('Initializing IA Café Auth v3.0...');

      try {
        Toast.init();
        PasswordToggle.init();
        LoginForm.init();
        RegisterForm.init();
        PasswordStrength.init();
        URLParams.init();
        MobileMenu.init();
        HeaderScroll.init();
        SocialLogin.init();

        // Auto-focus first empty input
        setTimeout(() => {
          const first = $('#email') || $('#fullName');
          if (first && !first.value) first.focus();
        }, 600);

        Logger.success('IA Café Auth v3.0 initialized!');
      } catch (err) {
        Logger.error('Init failed', err);
      }
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     SECTION 16: START
     ═══════════════════════════════════════════════════════════════════════ */

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => App.init());
  } else {
    App.init();
  }

  window.IAToast = Toast;
  window.IALogger = Logger;

})();
