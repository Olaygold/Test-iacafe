
// file: /js/fund-wallet.js
document.addEventListener('DOMContentLoaded', () => {
  
  // ============================================
  // ELEMENT REFERENCES
  // ============================================
  
  // Paga Elements
  const pagaStatus = document.getElementById('pagaStatus');
  const pagaAccountDisplay = document.getElementById('pagaAccountDisplay');
  const btnGeneratePaga = document.getElementById('btnGeneratePaga');
  const pagaFeeBadge = document.getElementById('pagaFeeBadge');

  // PalmPay Elements
  const palmpayStatus = document.getElementById('palmpayStatus');
  const palmpayAccountDisplay = document.getElementById('palmpayAccountDisplay');
  const btnGeneratePalmpay = document.getElementById('btnGeneratePalmpay');
  const palmpayFeeBadge = document.getElementById('palmpayFeeBadge');

  // SafeHaven Dynamic Elements
  const safehavenStatus = document.getElementById('safehavenStatus');
  const safehavenAccountDisplay = document.getElementById('safehavenAccountDisplay');
  const safehavenAmountInput = document.getElementById('safehavenAmount');
  const btnGenerateSafehaven = document.getElementById('btnGenerateSafehaven');
  const safehavenFeeBadge = document.getElementById('safehavenFeeBadge');

  // Balance Elements
  const currentBalanceEl = document.getElementById('currentBalance');
  const totalFundedEl = document.getElementById('totalFunded');

  // Toast
  const toastEl = document.getElementById('toastNotification');

  // Tab Elements
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  // Brand/Support Info
  const SUPPORT = { 
    brand: 'IA Café VTU', 
    waNumber: '2348156108288',
    accNo: '8156108288',
    accName: 'ISRAEL OLAYINKA'
  };

  // ============================================
  // TOAST NOTIFICATION SYSTEM
  // ============================================
  
  function showToast(message, type = 'success', title = null) {
    CafeUI.notify(message ?? '', type, title);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
  }

  // Global for onclick in HTML
  window.hideToast = hideToast;

  // ============================================
  // UTILITY FUNCTIONS
  // ============================================
  
  const fmtN = n => '₦' + Number(n || 0).toLocaleString();
  
  function showProcessing(msg, title) {
    if (window.UI?.showProcessing) {
      UI.showProcessing(msg, title);
    }
  }
  
  function hideProcessing() {
    if (window.UI?.hideProcessing) {
      UI.hideProcessing();
    }
  }

  function setButtonLoading(btn, loading, loadingText = 'Processing...') {
    if (!btn) return;
    if (loading) {
      btn.dataset.originalText = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${loadingText}`;
    } else {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.originalText || btn.innerHTML;
      delete btn.dataset.originalText;
    }
  }

  async function copyToClipboard(text, successMsg = 'Copied!') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, 'success');
      return true;
    } catch {
      showToast('Failed to copy', 'error');
      return false;
    }
  }

  // ============================================
  // TAB NAVIGATION
  // ============================================
  
  function initTabs() {
    tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.getAttribute('data-tab');
        
        // Update buttons
        tabBtns.forEach(b => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');

        // Update panels
        tabPanels.forEach(panel => {
          panel.classList.remove('active');
        });
        
        const targetPanel = document.getElementById(`panel-${tabId}`);
        if (targetPanel) {
          targetPanel.classList.add('active');
        }
      });
    });
  }

  // ============================================
  // LOAD USER DATA & BALANCE
  // ============================================
  
  async function loadUserData() {
    try {
      const r = await fetch('/api/dashboard', { credentials: 'include' });
      const d = await r.json();
      
      if (!d.success) throw new Error('Failed to load user data');

      // Store user data
      window.CUR_USER = d.user || {};

      // Update header
      const userNameHeader = document.getElementById('userNameHeader');
      if (userNameHeader) userNameHeader.textContent = d.user.full_name;

      const walletHeader = document.getElementById('walletHeader');
      if (walletHeader) walletHeader.textContent = fmtN(d.user.balance);

      // Update balance displays
      if (currentBalanceEl) currentBalanceEl.textContent = fmtN(d.user.balance);
      if (totalFundedEl) totalFundedEl.textContent = fmtN(d.user.deposit_total || d.user.total_funded || 0);

      // Update drawer if exists
      const userNameDrawer = document.getElementById('userNameDrawer');
      if (userNameDrawer) userNameDrawer.textContent = d.user.full_name;

      const userEmailDrawer = document.getElementById('userEmailDrawer');
      if (userEmailDrawer) userEmailDrawer.textContent = d.user.email;

      const userUIDDrawer = document.getElementById('userUIDDrawer');
      if (userUIDDrawer) userUIDDrawer.textContent = d.user.uid;

      const walletBalanceDrawer = document.getElementById('walletBalanceDrawer');
      if (walletBalanceDrawer) walletBalanceDrawer.textContent = fmtN(d.user.balance);

      // Auto-fill phone for manual funding
      const phone = d.user.phone || d.user.phone_number || d.user.msisdn || '';
      const mfPhoneEl = document.getElementById('mfPhone');
      if (mfPhoneEl && !mfPhoneEl.value && phone) {
        mfPhoneEl.value = phone;
      }

      return d.user;

    } catch (e) {
      console.error('Error loading user data:', e);
      
      const userNameHeader = document.getElementById('userNameHeader');
      if (userNameHeader) userNameHeader.textContent = 'Welcome';
      
      const walletHeader = document.getElementById('walletHeader');
      if (walletHeader) walletHeader.textContent = fmtN(0);

      return null;
    }
  }

  // ============================================
  // LOAD FEE METADATA
  // ============================================
  
  async function loadFeeMeta() {
    let meta = { paga_pct: 1.0, palmpay_pct: 1.0, safehaven_pct: 0.9 };
    
    try {
      const r = await fetch('/api/fund/fee-meta', { credentials: 'include' });
      const d = await r.json();
      if (d.status) meta = d;
    } catch (e) {
      console.error('Error loading fee meta:', e);
    }

    if (pagaFeeBadge) pagaFeeBadge.textContent = `~${meta.paga_pct}% fee`;
    if (palmpayFeeBadge) palmpayFeeBadge.textContent = `~${meta.palmpay_pct}% fee`;
    if (safehavenFeeBadge) safehavenFeeBadge.textContent = `~${meta.safehaven_pct}% fee`;
  }

  // ============================================
  // RENDER VIRTUAL ACCOUNT (New Design)
  // ============================================
  
  function renderAccountCard(container, acc) {
    if (!container) return;
    
    container.innerHTML = `
      <div class="va-account">
        <div class="va-account-row">
          <span class="va-account-label">Bank Name</span>
          <span class="va-account-value">${escapeHtml(acc.bank_name)}</span>
        </div>
        <div class="va-account-row">
          <span class="va-account-label">Account Name</span>
          <span class="va-account-value">${escapeHtml(acc.account_name)}</span>
        </div>
        <div class="va-account-row">
          <span class="va-account-label">Account Number</span>
          <div class="va-account-value">
            <span class="va-account-number">${acc.account_number}</span>
            <button class="copy-btn" data-copy="${acc.account_number}" title="Copy">
              <i class="bi bi-clipboard"></i>
            </button>
          </div>
        </div>
      </div>
    `;

    // Bind copy button
    const copyBtn = container.querySelector('.copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const success = await copyToClipboard(acc.account_number, 'Account number copied!');
        if (success) {
          copyBtn.classList.add('copied');
          copyBtn.innerHTML = '<i class="bi bi-check-lg"></i>';
          setTimeout(() => {
            copyBtn.classList.remove('copied');
            copyBtn.innerHTML = '<i class="bi bi-clipboard"></i>';
          }, 2000);
        }
      });
    }
  }

  // ============================================
  // RENDER DYNAMIC ACCOUNT (One-Time)
  // ============================================
  
  function renderDynamicAccount(container, acc) {
    if (!container) return;

    const amount = Number(acc.amount || 0);
    const expiresIn = acc.expires_in || '30 minutes';

    container.innerHTML = `
      <div class="va-account" style="border: 2px solid var(--accent); background: rgba(245,158,11,0.08);">
        <div class="d-flex justify-content-between align-items-center mb-3">
          <span class="badge" style="background: linear-gradient(135deg, #f59e0b, #d97706); color: #000; padding: 6px 12px; border-radius: 8px; font-weight: 700;">
            <i class="bi bi-lightning-charge-fill me-1"></i> One-Time Account
          </span>
          <span class="badge" style="background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); padding: 6px 12px; border-radius: 8px;">
            ${escapeHtml(acc.bank_name)}
          </span>
        </div>
        
        <div class="va-account-row">
          <span class="va-account-label">Account Name</span>
          <span class="va-account-value">${escapeHtml(acc.account_name)}</span>
        </div>
        <div class="va-account-row">
          <span class="va-account-label">Account Number</span>
          <div class="va-account-value">
            <span class="va-account-number">${acc.account_number}</span>
            <button class="copy-btn" data-copy="${acc.account_number}" title="Copy">
              <i class="bi bi-clipboard"></i>
            </button>
          </div>
        </div>
        <div class="va-account-row">
          <span class="va-account-label">Amount to Pay (Exact)</span>
          <span class="va-account-value" style="color: #22c55e; font-size: 1.3rem;">₦${amount.toLocaleString()}</span>
        </div>
        
        <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 12px; padding: 14px; margin-top: 16px;">
          <div style="display: flex; align-items: flex-start; gap: 10px;">
            <i class="bi bi-exclamation-triangle-fill" style="color: #ef4444; font-size: 1.2rem; flex-shrink: 0;"></i>
            <div>
              <div style="font-weight: 700; color: #ef4444; margin-bottom: 4px;">Important</div>
              <div style="font-size: 0.85rem; color: var(--text-muted);">
                Pay exactly <strong style="color: var(--accent);">₦${amount.toLocaleString()}</strong> within <strong style="color: var(--accent);">${expiresIn}</strong>. 
                This account expires after one use or when time runs out.
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Bind copy button
    const copyBtn = container.querySelector('.copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const success = await copyToClipboard(acc.account_number, 'Account number copied!');
        if (success) {
          copyBtn.classList.add('copied');
          copyBtn.innerHTML = '<i class="bi bi-check-lg"></i>';
          setTimeout(() => {
            copyBtn.classList.remove('copied');
            copyBtn.innerHTML = '<i class="bi bi-clipboard"></i>';
          }, 2000);
        }
      });
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ============================================
  // UPDATE STATUS DISPLAY
  // ============================================
  
  function setStatus(element, type, message) {
    if (!element) return;
    
    element.classList.remove('loading', 'success', 'error');
    
    const icons = {
      loading: 'bi-arrow-repeat',
      success: 'bi-check-circle-fill',
      error: 'bi-exclamation-circle-fill',
      info: 'bi-info-circle-fill'
    };

    if (type === 'loading') {
      element.classList.add('loading');
    } else if (type === 'success') {
      element.classList.add('success');
    } else if (type === 'error') {
      element.classList.add('error');
    }

    element.innerHTML = `<i class="bi ${icons[type] || icons.info}"></i><span>${message}</span>`;
  }

  // ============================================
  // LOAD VIRTUAL ACCOUNTS
  // ============================================
  
  async function loadVirtualAccounts() {
    setStatus(pagaStatus, 'loading', 'Loading account details...');
    setStatus(palmpayStatus, 'loading', 'Loading account details...');

    try {
      const r = await fetch('/api/fund/get-va', { cache: 'no-store', credentials: 'include' });
      const d = await r.json();
      
      const all = Array.isArray(d.accounts) ? d.accounts : [];
      
      // Filter by provider
      const paga = all.filter(x => x.bank_name === 'Paga');
      const palmpay = all.filter(x => (x.bank_name || '').toLowerCase().includes('palmpay'));

      // Render Paga
      if (paga.length) {
        setStatus(pagaStatus, 'success', 'Your Paga Virtual Account');
        renderAccountCard(pagaAccountDisplay, paga[0]);
        btnGeneratePaga?.classList.add('d-none');
      } else {
        setStatus(pagaStatus, 'info', 'No Paga account found. Generate one below.');
        if (pagaAccountDisplay) pagaAccountDisplay.innerHTML = '';
        btnGeneratePaga?.classList.remove('d-none');
      }

      // Render PalmPay
      if (palmpay.length) {
        setStatus(palmpayStatus, 'success', 'Your PalmPay Virtual Account');
        renderAccountCard(palmpayAccountDisplay, palmpay[0]);
        btnGeneratePalmpay?.classList.add('d-none');
      } else {
        setStatus(palmpayStatus, 'info', 'No PalmPay account found. Generate one below.');
        if (palmpayAccountDisplay) palmpayAccountDisplay.innerHTML = '';
        btnGeneratePalmpay?.classList.remove('d-none');
      }

    } catch (e) {
      console.error('Error loading VAs:', e);
      setStatus(pagaStatus, 'error', 'Failed to load. Please refresh.');
      setStatus(palmpayStatus, 'error', 'Failed to load. Please refresh.');
    }
  }

  // ============================================
  // GENERATE PAGA ACCOUNT
  // ============================================
  
  btnGeneratePaga?.addEventListener('click', async () => {
    setButtonLoading(btnGeneratePaga, true, 'Generating...');
    showProcessing('Generating your Paga virtual account...');

    try {
      const r = await fetch('/api/fund/paga', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const d = await r.json();

      if (d.status) {
        showToast('Paga virtual account created!', 'success');
        await loadVirtualAccounts();
      } else {
        showToast(d.message || 'Failed to generate account', 'error');
      }
    } catch (e) {
      console.error('Error generating Paga:', e);
      showToast('Server error. Please try again.', 'error');
    } finally {
      hideProcessing();
      setButtonLoading(btnGeneratePaga, false);
    }
  });

  // ============================================
  // GENERATE PALMPAY ACCOUNT
  // ============================================
  
  btnGeneratePalmpay?.addEventListener('click', async () => {
    setButtonLoading(btnGeneratePalmpay, true, 'Generating...');
    showProcessing('Generating your PalmPay virtual account...');

    try {
      const r = await fetch('/api/fund/palmpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const d = await r.json();

      if (d.status) {
        showToast('PalmPay virtual account created!', 'success');
        await loadVirtualAccounts();
      } else {
        showToast(d.message || 'Failed to generate account', 'error');
      }
    } catch (e) {
      console.error('Error generating PalmPay:', e);
      showToast('Server error. Please try again.', 'error');
    } finally {
      hideProcessing();
      setButtonLoading(btnGeneratePalmpay, false);
    }
  });

  // ============================================
  // GENERATE SAFEHAVEN DYNAMIC ACCOUNT
  // ============================================
  
  btnGenerateSafehaven?.addEventListener('click', async () => {
    const amount = parseFloat(safehavenAmountInput?.value || '0');

    if (!amount || amount < 100) {
      showToast('Enter a valid amount (minimum ₦100)', 'warning');
      safehavenAmountInput?.focus();
      return;
    }

    setButtonLoading(btnGenerateSafehaven, true, 'Generating...');
    showProcessing(`Generating one-time account for ₦${amount.toLocaleString()}...`);

    try {
      const r = await fetch('/api/fund/safehaven', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ amount })
      });
      const d = await r.json();

      if (d.status) {
        showToast('One-time account generated!', 'success');
        setStatus(safehavenStatus, 'success', 'Pay to this account:');
        renderDynamicAccount(safehavenAccountDisplay, d.account);
        safehavenAmountInput.value = '';
      } else {
        showToast(d.message || 'Failed to generate account', 'error');
      }
    } catch (e) {
      console.error('Error generating SafeHaven:', e);
      showToast('Server error. Please try again.', 'error');
    } finally {
      hideProcessing();
      setButtonLoading(btnGenerateSafehaven, false);
    }
  });

  // Enter key to generate
  safehavenAmountInput?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      btnGenerateSafehaven?.click();
    }
  });

  // ============================================
  // MANUAL FUNDING SECTION
  // ============================================
  
  function setupManualFunding() {
    const copyBtn = document.getElementById('btnCopyMFAcc');
    const btnWA = document.getElementById('btnManualWA');
    const form = document.getElementById('manualFundForm');

    // Copy account number
    copyBtn?.addEventListener('click', async () => {
      const success = await copyToClipboard(SUPPORT.accNo, 'Account number copied!');
      if (success) {
        copyBtn.innerHTML = '<i class="bi bi-check-lg"></i> Copied!';
        setTimeout(() => {
          copyBtn.innerHTML = '<i class="bi bi-clipboard"></i> Copy Account Number';
        }, 2000);
      }
    });

    // WhatsApp notification
    btnWA?.addEventListener('click', () => {
      const uid = window.CUR_USER?.uid || 'Unknown';
      const fullName = window.CUR_USER?.full_name || 'Unknown';
      const userPhone = document.getElementById('mfPhone')?.value
        || window.CUR_USER?.phone 
        || window.CUR_USER?.phone_number 
        || window.CUR_USER?.msisdn 
        || '';

      const channel = document.getElementById('mfChannel')?.value || '';
      const amount = parseFloat(document.getElementById('mfAmount')?.value || '0');
      const dateRaw = document.getElementById('mfDate')?.value || '';
      const sender = (document.getElementById('mfSender')?.value || '').trim();
      const ref = (document.getElementById('mfRef')?.value || '').trim();
      const note = (document.getElementById('mfNote')?.value || '').trim();

      // Validation
      if (!channel) {
        showToast('Please select the wallet used', 'warning');
        document.getElementById('mfChannel')?.focus();
        return;
      }
      if (!sender) {
        showToast('Please enter the sender name', 'warning');
        document.getElementById('mfSender')?.focus();
        return;
      }
      if (!dateRaw) {
        showToast('Please select the date and time', 'warning');
        document.getElementById('mfDate')?.focus();
        return;
      }
      if (!amount || amount < 2000) {
        showToast('Minimum manual funding is ₦2,000', 'warning');
        document.getElementById('mfAmount')?.focus();
        return;
      }

      // Format data
      const amountFmt = '₦' + Number(amount).toLocaleString();
      let dateStr = dateRaw;
      const dt = new Date(dateRaw);
      if (!isNaN(dt)) {
        dateStr = dt.toLocaleString('en-NG', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });
      }

      const paidTo = `${channel} (Acct: ${SUPPORT.accNo}, Name: ${SUPPORT.accName})`;

      // Build message
      const msg = `🏦 *MANUAL FUNDING REQUEST*
━━━━━━━━━━━━━━━━━━━━

📱 *Platform:* ${SUPPORT.brand}
🆔 *UID:* ${uid}
👤 *Name:* ${fullName}
📞 *Phone:* ${userPhone || 'N/A'}

━━━━━━━━━━━━━━━━━━━━

💳 *PAYMENT DETAILS*

📤 *Paid To:* ${paidTo}
👤 *Sender Name:* ${sender}
💰 *Amount:* ${amountFmt}
🏧 *Wallet Used:* ${channel}
📅 *Date/Time:* ${dateStr}
🔖 *Reference:* ${ref || 'N/A'}
📝 *Note:* ${note || 'N/A'}

━━━━━━━━━━━━━━━━━━━━

📎 Screenshot will be sent after this message.

Please credit my wallet once confirmed. Thank you! 🙏`;

      const url = `https://wa.me/${SUPPORT.waNumber}?text=${encodeURIComponent(msg)}`;
      window.open(url, '_blank');
    });

    // Form reset
    form?.addEventListener('reset', () => {
      setTimeout(() => {
        // Re-fill phone after reset
        const phone = window.CUR_USER?.phone || window.CUR_USER?.phone_number || '';
        const mfPhoneEl = document.getElementById('mfPhone');
        if (mfPhoneEl && phone) {
          mfPhoneEl.value = phone;
        }
      }, 100);
    });
  }

  // ============================================
  // COPY UID FROM DRAWER
  // ============================================
  
  document.addEventListener('click', async (e) => {
    if (e.target && e.target.id === 'copyUID') {
      const uid = document.getElementById('userUIDDrawer')?.textContent || '';
      if (uid && uid !== '...') {
        await copyToClipboard(uid, 'UID copied!');
      }
    }
  });

  // ============================================
  // GREETING TEXT
  // ============================================
  
  function setGreeting() {
    const greetingEl = document.getElementById('greetingText');
    if (!greetingEl) return;

    const hour = new Date().getHours();
    let greeting = 'Good day!';
    
    if (hour < 12) greeting = 'Good morning! ☀️';
    else if (hour < 17) greeting = 'Good afternoon! 🌤️';
    else greeting = 'Good evening! 🌙';

    greetingEl.textContent = greeting;
  }

  // ============================================
  // INITIALIZE
  // ============================================
  
  async function init() {
    // Set greeting
    setGreeting();

    // Initialize tabs
    initTabs();

    // Load user data
    await loadUserData();

    // Load fee metadata
    await loadFeeMeta();

    // Load virtual accounts
    await loadVirtualAccounts();

    // Setup manual funding
    setupManualFunding();

    // Load offcanvas if Common is available
    if (typeof Common !== 'undefined') {
      Common.greet?.();
      Common.loadOffcanvas?.();
    }
  }

  // Run initialization
  init();

});
