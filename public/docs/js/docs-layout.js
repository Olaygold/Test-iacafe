
/**
 * IA-Café Documentation Layout System
 * Loads sidebar, footer, and handles navigation
 */

(function() {
    'use strict';

    // Page order for prev/next navigation
    const pageOrder = [
        { id: 'overview',        title: 'Overview',         url: '/developers'           },
        { id: 'getting-started', title: 'Quick Start',      url: '/docs/getting-started' },
        { id: 'airtime',         title: 'Airtime',          url: '/docs/airtime'         },
        { id: 'data',            title: 'Data (VTU)',        url: '/docs/data'            },
        { id: 'budget-data',     title: 'Budget Data',      url: '/docs/budget-data'     },
        { id: 'electricity',     title: 'Electricity',      url: '/docs/electricity'     },
        { id: 'cable',           title: 'Cable TV',         url: '/docs/cable'           },
        { id: 'betting',         title: 'Betting',          url: '/docs/betting'         },
        { id: 'epins',           title: 'ePINs',            url: '/docs/epins'           },
        { id: 'smm',             title: 'SMM Panel',        url: '/docs/smm'             },
        { id: 'airtime-to-cash', title: 'Airtime to Cash',  url: '/docs/a2c'             }, // ← NEW
        { id: 'verify',          title: 'Verify Customer',  url: '/docs/verify'          },
        { id: 'orders',          title: 'Orders & Requery', url: '/docs/orders'          },
        { id: 'webhooks',        title: 'Webhooks',         url: '/docs/webhooks'        }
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
        navLinks.forEach(link => {
            if (link.dataset.page === currentPageId) {
                link.classList.add('active');
            } else {
                link.classList.remove('active');
            }
        });
    }

    // Setup footer navigation (prev/next)
    function setupFooterNav() {
        const footerNav = document.getElementById('footerNav');
        if (!footerNav) return;

        const currentIndex = pageOrder.findIndex(p => p.id === currentPageId);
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
            html += '<div class="footer-nav-item" style="visibility: hidden;"></div>';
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
                <a href="/developers" class="footer-nav-item">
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
            menuToggle.addEventListener('click', () => {
                sidebar.classList.toggle('open');
                sidebarOverlay.classList.toggle('show');
            });

            sidebarOverlay.addEventListener('click', () => {
                sidebar.classList.remove('open');
                sidebarOverlay.classList.remove('show');
            });
        }
    }

    // Copy code functionality
    function setupCopyButtons() {
        document.querySelectorAll('.code-copy').forEach(btn => {
            btn.addEventListener('click', function() {
                const codeBlock = this.closest('.code-block');
                const code = codeBlock.querySelector('pre').textContent;

                navigator.clipboard.writeText(code).then(() => {
                    const originalHTML = this.innerHTML;
                    this.innerHTML = '<i class="bi bi-check"></i> Copied!';
                    this.classList.add('copied');

                    setTimeout(() => {
                        this.innerHTML = originalHTML;
                        this.classList.remove('copied');
                    }, 2000);
                }).catch(err => {
                    console.error('Failed to copy:', err);
                });
            });
        });
    }

    // Tab switching
    function setupTabs() {
        document.querySelectorAll('.tab').forEach(tab => {
            tab.addEventListener('click', function() {
                const tabId = this.dataset.tab;
                const tabGroup = this.closest('.tabs').parentElement;

                // Deactivate all tabs and contents in this group
                tabGroup.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
                tabGroup.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));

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
