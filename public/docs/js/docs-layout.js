/**
 * IA-Café Documentation Layout System
 * Loads sidebar, footer, and handles navigation
 */

(function () {
  'use strict';

  // Page order for prev/next navigation
  const pageOrder = [
    { id: 'overview', title: 'Overview', url: '/developer' },
    { id: 'getting-started', title: 'Quick Start', url: '/docs/getting-started' },
    { id: 'airtime', title: 'Airtime', url: '/docs/airtime' },

    { id: 'budget-data', title: 'Budget Data', url: '/docs/budget-data' },
    { id: 'electricity', title: 'Electricity', url: '/docs/electricity' },

    { id:'exam-pins',title:'Exam PINs',url:'/docs/exam-pins' },
    { id: 'epins', title: 'ePINs', url: '/docs/epins' },
    { id: 'smm', title: 'SMM Panel', url: '/docs/smm' },
    { id: 'airtime-to-cash', title: 'Airtime to Cash', url: '/docs/a2c' }, // ← NEW
    { id: 'verify', title: 'Verify Customer', url: '/docs/verify' },
    { id: 'orders', title: 'Orders & Requery', url: '/docs/orders' },
    { id: 'webhooks', title: 'Webhooks', url: '/docs/webhooks' },
  ];

  // Get current page ID from body data attribute
  const currentPageId = document.body.dataset.page || 'overview';

  // Load component
  async function loadComponent(url, targetId) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Failed to load ' + url);
      const html = await response.text();
      document.getElementById(targetId).innerHTML = html;
      return true;
    } catch (error) {
      console.error('Error loading component:', error);
      return false;
    }
  }

  // Set active nav link
  function setActiveNavLink() {
    const navLinks = document.querySelectorAll('.nav-link[data-page]');
    navLinks.forEach((link) => {
      if (link.dataset.page === currentPageId) {
        link.classList.add('active');
        link.setAttribute('aria-current', 'page');
      } else {
        link.classList.remove('active');
      }
    });
  }

  // Setup footer navigation (prev/next)
  function setupFooterNav() {
    const footerNav = document.getElementById('footerNav');
    if (!footerNav) return;

    const currentIndex = pageOrder.findIndex((p) => p.id === currentPageId);
    if (currentIndex === -1) return;

    let html = '';

    // Previous link
    if (currentIndex > 0) {
      const prev = pageOrder[currentIndex - 1];
      html += `
                <a href="${prev.url}" class="footer-nav-item">
                    <div class="footer-nav-label">Previous</div>
                    <div class="footer-nav-title">
                        <i class="bi bi-arrow-left"></i> ${prev.title}
                    </div>
                </a>
            `;
    } else {
      html += '<div class="footer-nav-item" data-ui="s2e6256f0"></div>';
    }

    // Next link
    if (currentIndex < pageOrder.length - 1) {
      const next = pageOrder[currentIndex + 1];
      html += `
                <a href="${next.url}" class="footer-nav-item">
                    <div class="footer-nav-label">Next</div>
                    <div class="footer-nav-title">
                        ${next.title} <i class="bi bi-arrow-right"></i>
                    </div>
                </a>
            `;
    } else {
      html += `
                <a href="/developer" class="footer-nav-item">
                    <div class="footer-nav-label">Back to</div>
                    <div class="footer-nav-title">
                        Documentation Home <i class="bi bi-arrow-right"></i>
                    </div>
                </a>
            `;
    }

    footerNav.innerHTML = html;
  }

  // Setup mobile menu toggle
  function setupMobileMenu() {
    const menuToggle = document.getElementById('menuToggle');
    const sidebar = document.getElementById('sidebar');
    const sidebarOverlay = document.getElementById('sidebarOverlay');

    if (menuToggle && sidebar && sidebarOverlay) {
      menuToggle.setAttribute('aria-controls', 'sidebar');
      const main = document.querySelector('main,.main-content');
      function show(open) {
        const small = menuToggle.getClientRects().length > 0;
        open = small && open;
        sidebar.inert = small && !open;
        if (main && !main.contains(menuToggle)) main.inert = open;
        sidebar.classList.toggle('open', open);
        sidebarOverlay.classList.toggle('show', open);
        menuToggle.setAttribute('aria-expanded', String(open));
        menuToggle.setAttribute('aria-label', open ? 'Close documentation menu' : 'Open documentation menu');
        if (open) (sidebar.querySelector('.nav-link.active') || sidebar.querySelector('a')).focus();
      }
      show(false);
      menuToggle.onclick = () => show(!sidebar.classList.contains('open'));
      function hide() {
        show(false);
        menuToggle.focus();
      }
      sidebarOverlay.onclick = hide;
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sidebar.classList.contains('open')) hide();
      });
      addEventListener('resize', () => {
        if (!menuToggle.getClientRects().length || !sidebar.classList.contains('open')) show(false);
      });
    }
  }
  function setupCopyButtons() {
    document.querySelectorAll('.code-copy').forEach((btn) => {
      btn.onclick = () => {
        const pre = btn.closest('.code-block')?.querySelector('pre');
        if (pre) Atlas.copy(pre.textContent);
        else Atlas.toast('Select the example to copy it.', 'warning');
      };
    });
  }

  // Tab switching
  function setupTabs() {
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.setAttribute('aria-pressed', String(tab.classList.contains('active')));
      tab.addEventListener('click', function () {
        const tabId = this.dataset.tab;
        const tabGroup = this.closest('.tabs').parentElement;

        // Deactivate all tabs and contents in this group
        tabGroup.querySelectorAll('.tab').forEach((t) => {
          t.classList.remove('active');
          t.setAttribute('aria-pressed', String(t === this));
        });
        tabGroup.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));

        // Activate clicked tab
        this.classList.add('active');
        const content = tabGroup.querySelector(`#${tabId}`);
        if (content) content.classList.add('active');
      });
    });
  }

  // Initialize everything when DOM is ready
  async function init() {
    // Load sidebar
    const sidebarContainer = document.getElementById('sidebarContainer');
    if (sidebarContainer) {
      await loadComponent('/docs/components/sidebar.html', 'sidebarContainer');
      setActiveNavLink();
      setupMobileMenu();
    }

    // Load footer
    const footerContainer = document.getElementById('footerContainer');
    if (footerContainer) {
      await loadComponent('/docs/components/footer.html', 'footerContainer');
      setupFooterNav();
    }

    // Setup interactive elements
    setupCopyButtons();
    setupTabs();
  }

  // Run when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
