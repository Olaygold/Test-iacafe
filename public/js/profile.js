
// /js/profile.js
document.addEventListener('DOMContentLoaded', () => {
  // Initialize Common functions if available
  if (typeof Common !== 'undefined') {
    Common.greet?.();
    Common.loadOffcanvas?.().then?.(Common.loadDashboardPieces);
  }

  initProfile();
});

// ============================================
// UTILITY FUNCTIONS
// ============================================

const fmt = n => '₦' + Number(n || 0).toLocaleString('en-NG',{minimumFractionDigits:2,maximumFractionDigits:2});
const qs = s => document.querySelector(s);
const qsa = s => [...document.querySelectorAll(s)];

// ============================================
// TOAST NOTIFICATION SYSTEM
// ============================================

function showToast(message, type = 'success', title = null) {
  const toast = qs('#toastNotification');
  if (!toast) {
    // Fallback to Common.toast if available
    if (typeof Common !== 'undefined' && Common.toast) {
      Common.toast(message, type);
    }
    return;
  }

  const icon = toast.querySelector('.toast-icon i');
  const titleEl = toast.querySelector('.toast-title');
  const msgEl = toast.querySelector('.toast-message');

  const icons = {
    success: 'bi-check-circle-fill',
    error: 'bi-exclamation-circle-fill',
    warning: 'bi-exclamation-triangle-fill',
    info: 'bi-info-circle-fill'
  };

  const titles = {
    success: 'Success',
    error: 'Error',
    warning: 'Warning',
    info: 'Info'
  };

  toast.classList.remove('success', 'error', 'warning', 'info');
  toast.classList.add(type);

  if (icon) icon.className = `bi ${icons[type] || icons.info}`;
  if (titleEl) titleEl.textContent = title || titles[type] || 'Notification';
  if (msgEl) msgEl.textContent = message;

  toast.classList.add('show');

  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => hideToast(), 5000);
}

function hideToast() {
  const toast = qs('#toastNotification');
  if (toast) toast.classList.remove('show');
}

// Global for onclick
window.hideToast = hideToast;

// ============================================
// MODAL FUNCTIONS
// ============================================

function openModal(modalId) {
  const modal = qs(`#${modalId}`);
  if (modal) {
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
}

function closeModal(modalId) {
  const modal = qs(`#${modalId}`);
  if (modal) {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';

    // Clear error/success messages
    modal.querySelectorAll('.modal-error, .modal-success').forEach(el => {
      el.classList.remove('show');
    });
  }
}

// Global for onclick
window.closeModal = closeModal;

// ============================================
// BUTTON LOADING STATE
// ============================================

function setLoading(btn, state, text = 'Processing...') {
  if (!btn) return;
  if (state) {
    btn.dataset.old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>${text}`;
  } else {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.old || btn.innerHTML;
    delete btn.dataset.old;
  }
}

// ============================================
// MODAL FEEDBACK
// ============================================

function showModalError(modalId, message) {
  const modal = qs(`#${modalId}`);
  if (!modal) return;

  const errorEl = modal.querySelector('.modal-error');
  const textEl = errorEl?.querySelector('span');

  if (errorEl && textEl) {
    textEl.textContent = message;
    errorEl.classList.add('show');
  }

  // Hide success if showing
  modal.querySelector('.modal-success')?.classList.remove('show');
}

function showModalSuccess(modalId, message) {
  const modal = qs(`#${modalId}`);
  if (!modal) return;

  const successEl = modal.querySelector('.modal-success');
  const textEl = successEl?.querySelector('span');

  if (successEl && textEl) {
    textEl.textContent = message;
    successEl.classList.add('show');
  }

  // Hide error if showing
  modal.querySelector('.modal-error')?.classList.remove('show');
}

function feedbackShake(modalId) {
  const card = qs(`#${modalId} .modal-card`);
  if (!card) return;
  card.animate(
    [
      { transform: 'translateX(0)' },
      { transform: 'translateX(-8px)' },
      { transform: 'translateX(8px)' },
      { transform: 'translateX(-6px)' },
      { transform: 'translateX(6px)' },
      { transform: 'translateX(0)' }
    ],
    { duration: 450, easing: 'ease-in-out' }
  );
}

function confetti() {
  if (typeof Common !== 'undefined' && Common.confettiBurst) {
    Common.confettiBurst();
  }
}

// ============================================
// INITIALIZE PROFILE
// ============================================

async function initProfile() {
  await loadProfile();
  await loadDevCounts();
  bindProfileActions();
  bindModalOpeners();
}

// ============================================
// LOAD PROFILE DATA
// ============================================

async function loadProfile() {
  try {
    const res = await fetch('/api/profile/me');
    const { success, user, msg } = await res.json();

    if (!success) {
      showToast(msg || 'Failed to load profile', 'error');
      return;
    }

    // Header
    const headerName = qs('#userNameHeader');
    if (headerName) headerName.textContent = user.full_name || user.email;

    const headerWallet = qs('#walletHeader');
    if (headerWallet) headerWallet.textContent = fmt(user.balance);

    // Avatar initials
    const initials = getInitials(user.full_name || user.email);
    const avatarInitials = qs('#avatarInitials');
    if (avatarInitials) avatarInitials.textContent = initials;

    // Profile Hero
    const profileName = qs('#profileName');
    if (profileName) profileName.textContent = user.full_name || 'User';

    const profileEmail = qs('#profileEmail');
    if (profileEmail) profileEmail.textContent = user.email;

    // User Level
    const userLevel = qs('#userLevel');
    if (userLevel) userLevel.textContent = user.level || 'Standard Member';

    // Stats Grid
    const statBalance = qs('#statBalance');
    if (statBalance) statBalance.textContent = fmt(user.balance);

    const statDeposits = qs('#statDeposits');
    if (statDeposits) statDeposits.textContent = fmt(user.deposit_total || 0);

    const statTransactions = qs('#statTransactions');
    if (statTransactions) statTransactions.textContent = user.transaction_count || '0';

    const statReferrals = qs('#statReferrals');
    if (statReferrals) statReferrals.textContent = user.referral_count || '0';

    // Account Information Cards
    const infoName = qs('#infoName');
    if (infoName) infoName.textContent = user.full_name || '-';

    const infoEmail = qs('#infoEmail');
    if (infoEmail) infoEmail.textContent = user.email;

    const infoPhoneSpan = qs('#infoPhone span');
    if (infoPhoneSpan) infoPhoneSpan.textContent = user.phone || 'Not set';

    const infoJoined = qs('#infoJoined');
    if (infoJoined && user.created_at) {
      infoJoined.textContent = new Date(user.created_at).toLocaleDateString('en-NG', {
        year: 'numeric', month: 'long', day: 'numeric'
      });
    }

    const infoUID = qs('#infoUID');
    if (infoUID) infoUID.textContent = user.uid || user.id || '-';

    // Security Statuses
    updateSecurityStatuses(user);

    // Referral Section
    const refCode = qs('#refCode');
    if (refCode) refCode.textContent = user.referral_code || user.uid || 'N/A';

    const refCount = qs('#refCount');
    if (refCount) refCount.textContent = user.referral_count || '0';

    const refEarnings = qs('#refEarnings');
    if (refEarnings) refEarnings.textContent = fmt(user.referral_earnings || 0);

    // Load recent activity
    loadRecentActivity();

  } catch (e) {
    console.error('Error loading profile:', e);
    showToast('Error loading profile data', 'error');
  }
}

function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function updateSecurityStatuses(user) {
  // PIN Status
  const pinStatus = qs('#pinStatus');
  if (pinStatus) {
    if (user.pin_set) {
      pinStatus.className = 'security-status active';
      pinStatus.innerHTML = '<i class="bi bi-check-circle-fill"></i> Set';
    } else {
      pinStatus.className = 'security-status warning';
      pinStatus.innerHTML = '<i class="bi bi-exclamation-circle-fill"></i> Not Set';
    }
  }

  // Phone Status
  const phoneStatus = qs('#phoneStatus');
  if (phoneStatus) {
    if (user.phone_locked) {
      phoneStatus.className = 'security-status locked';
      phoneStatus.innerHTML = '<i class="bi bi-lock-fill"></i> Locked';
    } else if (user.phone) {
      phoneStatus.className = 'security-status active';
      phoneStatus.innerHTML = '<i class="bi bi-check-circle-fill"></i> Added';
    } else {
      phoneStatus.className = 'security-status warning';
      phoneStatus.innerHTML = '<i class="bi bi-exclamation-circle-fill"></i> Not Set';
    }
  }
}

// ============================================
// LOAD DEVELOPER COUNTS
// ============================================

async function loadDevCounts() {
  try {
    // API Keys count
    const keysRes = await fetch('/api/dev/api-keys');
    const keysData = await keysRes.json();
    if (keysData.success) {
      const count = qs('#apiKeysCount');
      if (count) count.textContent = keysData.keys?.length || 0;
    }

    // IPs count
    const ipsRes = await fetch('/api/dev/ip-allowlist');
    const ipsData = await ipsRes.json();
    if (ipsData.success) {
      const count = qs('#ipCount');
      if (count) count.textContent = ipsData.cidrs?.length || 0;
    }

    // Webhooks count
    const whRes = await fetch('/api/dev/webhooks');
    const whData = await whRes.json();
    if (whData.success) {
      const count = qs('#webhooksCount');
      if (count) count.textContent = whData.webhooks?.length || 0;
    }
  } catch (e) {
    console.error('Error loading dev counts:', e);
  }
}

// ============================================
// RECENT ACTIVITY
// ============================================

async function loadRecentActivity() {
  const list = qs('#activityList');
  if (!list) return;

  try {
    const res = await fetch('/api/dashboard', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.success || !Array.isArray(data.transactions)) throw Error('Activity unavailable');
    const activities = data.transactions.map(t => ({
      type: 'transaction', created_at: t.created_at,
      title: String(t.type || 'Transaction').replace(/^hub_/, '').replace(/_/g, ' '),
      description: String(t.status || '').replace(/_/g, ' ')
    }));
    if (!activities.length) {
      list.innerHTML = `
        <div class="activity-item">
          <div class="activity-icon login"><i class="bi bi-info-circle"></i></div>
          <div class="activity-details">
            <div class="activity-title">No recent activity</div>
            <div class="activity-meta">Your activity will appear here</div>
          </div>
        </div>
      `;
      return;
    }

    list.innerHTML = activities.slice(0, 5).map(a => {
      const iconClass = getActivityIconClass(a.type);
      const icon = getActivityIcon(a.type);
      const timeAgo = formatTimeAgo(a.created_at);

      return `
        <div class="activity-item">
          <div class="activity-icon ${iconClass}"><i class="bi bi-${icon}"></i></div>
          <div class="activity-details">
            <div class="activity-title">${escapeHtml(a.title || a.type)}</div>
            <div class="activity-meta">${escapeHtml(a.description || '')}</div>
          </div>
          <div class="activity-time">${timeAgo}</div>
        </div>
      `;
    }).join('');

  } catch (e) {
    console.error('Error loading activity:', e);
    list.innerHTML = `
      <div class="activity-item">
        <div class="activity-icon security"><i class="bi bi-exclamation-circle"></i></div>
        <div class="activity-details">
          <div class="activity-title">Could not load activity</div>
          <div class="activity-meta">Please refresh the page</div>
        </div>
      </div>
    `;
  }
}

function getActivityIconClass(type) {
  const map = {
    login: 'login',
    purchase: 'purchase',
    transaction: 'purchase',
    security: 'security',
    wallet: 'wallet',
    deposit: 'wallet',
    fund: 'wallet'
  };
  return map[type?.toLowerCase()] || 'login';
}

function getActivityIcon(type) {
  const map = {
    login: 'box-arrow-in-right',
    purchase: 'cart-check',
    transaction: 'receipt',
    security: 'shield-check',
    wallet: 'wallet2',
    deposit: 'plus-circle',
    fund: 'plus-circle'
  };
  return map[type?.toLowerCase()] || 'clock-history';
}

function formatTimeAgo(date) {
  if (!date) return '';
  const now = new Date();
  const then = new Date(date);
  const diff = Math.floor((now - then) / 1000);

  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return then.toLocaleDateString('en-NG', { month: 'short', day: 'numeric' });
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ============================================
// BIND MODAL OPENERS
// ============================================

function bindModalOpeners() {
  // Security section buttons
  qs('#changePasswordBtn')?.addEventListener('click', () => openModal('modalPassword'));
  qs('#changePinBtn')?.addEventListener('click', () => openModal('modalPin'));
  qs('#updatePhoneBtn')?.addEventListener('click', () => openModal('modalPhone'));
  qs('#editPhoneBtn')?.addEventListener('click', () => openModal('modalPhone'));

  // Developer section cards
  qs('#apiKeysCard')?.addEventListener('click', () => {
    qs('#keySuccessText').textContent='';
    qs('#keySuccess').classList.remove('show');
    openModal('modalApiKey');
    const list=qs('#apiUsage');list.textContent='Loading…';
    fetch('/api/dev/usage').then(r=>r.json()).then(data=>{if(!data.success)throw Error();list.textContent=data.rows.length?'':'No requests yet.';for(const row of data.rows){const li=document.createElement('li');li.textContent=`${new Date(row.created_at).toLocaleString()} · Key ${row.key_id} · ${row.route} · HTTP ${row.status}`;list.append(li);}}).catch(()=>list.textContent='Usage unavailable.');
    loadKeys();
  });

  qs('#ipAllowlistCard')?.addEventListener('click', () => {
    openModal('modalIPs');
    loadIPs();
  });

  qs('#webhooksCard')?.addEventListener('click', () => {
    const saved=qs('#modalWebhook .modal-success span');if(saved)saved.textContent='';
    openModal('modalWebhook');
    const history=qs('#deliveryHistory');history.textContent='Loading…';
    fetch('/api/dev/deliveries').then(r=>r.json()).then(d=>{if(!d.success)throw Error();history.textContent=d.rows.length?'':'No deliveries yet.';for(const row of d.rows){const li=document.createElement('li');li.textContent=`${new Date(row.created_at).toLocaleString()} · ${row.event} · ${row.status} · ${row.attempts} attempts`;history.append(li);}}).catch(()=>history.textContent='Delivery log unavailable.');
    loadWebhooks();
  });

  // Close on overlay click
  qsa('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        closeModal(overlay.id);
      }
    });
  });

  // Close on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      qsa('.modal-overlay.open').forEach(m => closeModal(m.id));
    }
  });
}

// ============================================
// BIND PROFILE ACTIONS
// ============================================

function bindProfileActions() {
  // Copy UID
  qs('#copyUIDBtn')?.addEventListener('click', async () => {
    const uid = qs('#infoUID')?.textContent;
    if (uid && uid !== '...') {
      try {
        await navigator.clipboard.writeText(uid);
        showToast('UID copied to clipboard', 'success');
      } catch {
        showToast('Failed to copy UID', 'error');
      }
    }
  });

  // Copy referral code
  qs('#copyRefCodeBtn')?.addEventListener('click', async () => {
    const code = qs('#refCode')?.textContent;
    if (code && code !== 'LOADING...') {
      try {
        await navigator.clipboard.writeText(code);
        showToast('Referral code copied!', 'success');
      } catch {
        showToast('Failed to copy code', 'error');
      }
    }
  });

  // Share referral
  qs('#shareRefBtn')?.addEventListener('click', async () => {
    const code = qs('#refCode')?.textContent;
    const shareData = {
      title: 'Join IA Café VTU',
      text: `Use my referral code: ${code} to sign up on IA Café VTU and get bonus on your first deposit!`,
      url: `${window.location.origin}/register?ref=${code}`
    };

    if (navigator.share) {
      try {
        await navigator.share(shareData);
      } catch { /* cancelled */ }
    } else {
      try {
        await navigator.clipboard.writeText(shareData.url);
        showToast('Referral link copied!', 'success');
      } catch {
        showToast('Failed to share', 'error');
      }
    }
  });

  // Update Phone
  qs('#btnUpdatePhone')?.addEventListener('click', handleUpdatePhone);

  // Change Password
  qs('#btnChangePwd')?.addEventListener('click', handleChangePassword);

  // Change PIN
  qs('#btnChangePin')?.addEventListener('click', handleChangePin);

  // API Keys
  qs('#btnCreateKey')?.addEventListener('click', createKey);

  // IP Allowlist
  qs('#btnAddIP')?.addEventListener('click', addNewIP);
  qs('#btnSaveIPs')?.addEventListener('click', saveIPs);

  // Webhooks
  qs('#btnCreateWebhook')?.addEventListener('click', createWebhook);

  // Delegated events for dynamic content
  qs('#keysTbody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-revoke-id]');
    if (btn) revokeKey(btn.getAttribute('data-revoke-id'));
  });

  qs('#webhooksList')?.addEventListener('click', (e) => {
    const testBtn = e.target.closest('[data-test-id]');
    const delBtn = e.target.closest('[data-del-id]');
    if (testBtn) testWebhook(testBtn.getAttribute('data-test-id'));
    if (delBtn) deleteWebhook(delBtn.getAttribute('data-del-id'));
  });
}

// ============================================
// UPDATE PHONE HANDLER
// ============================================

async function handleUpdatePhone(ev) {
  const btn = ev.currentTarget;
  const new_phone = qs('#newPhone')?.value.trim();
  const password = qs('#phonePwd')?.value;

  // Clear previous messages
  qs('#modalPhone .modal-error')?.classList.remove('show');
  qs('#modalPhone .modal-success')?.classList.remove('show');

  if (!new_phone || !password) {
    showModalError('modalPhone', 'Please enter new phone number and password');
    feedbackShake('modalPhone');
    return;
  }

  if (!/^0[789]\d{9}$/.test(new_phone)) {
    showModalError('modalPhone', 'Enter a valid Nigerian phone number (e.g., 08012345678)');
    feedbackShake('modalPhone');
    return;
  }

  setLoading(btn, true, 'Updating...');

  try {
    const res = await fetch('/api/profile/phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ new_phone, password })
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      showModalSuccess('modalPhone', 'Phone number updated successfully!');
      confetti();

      // Update UI
      const infoPhone = qs('#infoPhone span');
      if (infoPhone) infoPhone.textContent = new_phone;

      const phoneStatus = qs('#phoneStatus');
      if (phoneStatus) {
        phoneStatus.className = 'security-status locked';
        phoneStatus.innerHTML = '<i class="bi bi-lock-fill"></i> Locked';
      }

      setTimeout(() => {
        qs('#newPhone').value = '';
        qs('#phonePwd').value = '';
        closeModal('modalPhone');
      }, 2000);
    } else {
      showModalError('modalPhone', data.msg || 'Failed to update phone number');
      feedbackShake('modalPhone');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalPhone', 'Network error. Please try again.');
    feedbackShake('modalPhone');
  }
}

// ============================================
// CHANGE PASSWORD HANDLER
// ============================================

async function handleChangePassword(ev) {
  const btn = ev.currentTarget;
  const old_password = qs('#oldPwd')?.value;
  const new_password = qs('#newPwd')?.value;
  const confirm_password = qs('#confirmPwd')?.value;

  qs('#modalPassword .modal-error')?.classList.remove('show');
  qs('#modalPassword .modal-success')?.classList.remove('show');

  if (!old_password || !new_password || !confirm_password) {
    showModalError('modalPassword', 'Please fill in all fields');
    feedbackShake('modalPassword');
    return;
  }

  if (new_password.length<10||new TextEncoder().encode(new_password).length>72) {
    showModalError('modalPassword', 'New password must be at least 10 characters and at most 72 bytes');
    feedbackShake('modalPassword');
    return;
  }

  if (new_password !== confirm_password) {
    showModalError('modalPassword', 'New passwords do not match');
    feedbackShake('modalPassword');
    return;
  }

  setLoading(btn, true, 'Updating...');

  try {
    const res = await fetch('/api/profile/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_password, new_password, confirm_password })
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      showModalSuccess('modalPassword', 'Password updated successfully!');
      confetti();

      setTimeout(() => {
        qs('#oldPwd').value = '';
        qs('#newPwd').value = '';
        qs('#confirmPwd').value = '';
        closeModal('modalPassword');
      }, 2000);
    } else {
      showModalError('modalPassword', data.msg || 'Failed to update password');
      feedbackShake('modalPassword');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalPassword', 'Network error. Please try again.');
    feedbackShake('modalPassword');
  }
}

// ============================================
// CHANGE PIN HANDLER
// ============================================

async function handleChangePin(ev) {
  const btn = ev.currentTarget;
  const old_pin = qs('#oldPin')?.value;
  const new_pin = qs('#newPin')?.value;
  const confirm_pin = qs('#confirmPin')?.value;

  qs('#modalPin .modal-error')?.classList.remove('show');
  qs('#modalPin .modal-success')?.classList.remove('show');

  if (!old_pin || !new_pin || !confirm_pin) {
    showModalError('modalPin', 'Please fill in all PIN fields');
    feedbackShake('modalPin');
    return;
  }

  if (!/^\d{4}$/.test(old_pin) || !/^\d{4}$/.test(new_pin) || !/^\d{4}$/.test(confirm_pin)) {
    showModalError('modalPin', 'PINs must be exactly 4 digits');
    feedbackShake('modalPin');
    return;
  }

  if (new_pin !== confirm_pin) {
    showModalError('modalPin', 'New PINs do not match');
    feedbackShake('modalPin');
    return;
  }

  setLoading(btn, true, 'Updating...');

  try {
    const res = await fetch('/api/profile/pin/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_pin, new_pin, confirm_pin })
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      showModalSuccess('modalPin', 'Transaction PIN updated successfully!');
      confetti();

      const pinStatus = qs('#pinStatus');
      if (pinStatus) {
        pinStatus.className = 'security-status active';
        pinStatus.innerHTML = '<i class="bi bi-check-circle-fill"></i> Set';
      }

      setTimeout(() => {
        qs('#oldPin').value = '';
        qs('#newPin').value = '';
        qs('#confirmPin').value = '';
        closeModal('modalPin');
      }, 2000);
    } else {
      showModalError('modalPin', data.msg || 'Failed to update PIN');
      feedbackShake('modalPin');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalPin', 'Network error. Please try again.');
    feedbackShake('modalPin');
  }
}

// ============================================
// API KEYS
// ============================================

async function loadKeys() {
  const tbody = qs('#keysTbody');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="4" data-ui="sfd379f9a"><div class="spinner-border spinner-border-sm"></div> Loading...</td></tr>`;

  try {
    const res = await fetch('/api/dev/api-keys');
    const data = await res.json();

    if (!data.success) {
      tbody.innerHTML = `<tr><td colspan="4" data-ui="s8c811711">Failed to load API keys</td></tr>`;
      return;
    }

    if (!data.keys?.length) {
      tbody.innerHTML = `<tr><td colspan="4" data-ui="s6a5ca397">No API keys yet. Create one above.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.keys.map(k => `
      <tr>
        <td data-ui="seed0f8fb">${escapeHtml(k.name)} · #${k.id}<br><small>${escapeHtml(k.scopes?.join(', ')||'read')}</small></td>
        <td><span class="api-key-prefix">${k.prefix}...${k.last4 || '****'}</span></td>
        <td>${new Date(k.created_at).toLocaleDateString()}</td>
        <td><button class="api-key-delete" data-revoke-id="${k.id}" title="Revoke key"><i class="bi bi-trash"></i></button></td>
      </tr>
    `).join('');

    const count = qs('#apiKeysCount');
    if (count) count.textContent = data.keys.length;

  } catch (e) {
    console.error('Error loading keys:', e);
    tbody.innerHTML = `<tr><td colspan="4" data-ui="s8c811711">Error loading API keys</td></tr>`;
  }
}

async function createKey() {
  const nameInput = qs('#newKeyName');
  const name = nameInput?.value.trim();

  qs('#modalApiKey .modal-error')?.classList.remove('show');
  qs('#modalApiKey .modal-success')?.classList.remove('show');

  if (!name) {
    showModalError('modalApiKey', 'Please enter a name for the API key');
    return;
  }

  const btn = qs('#btnCreateKey');
  setLoading(btn, true, 'Creating...');

  try {
    const res = await fetch('/api/dev/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({name,scopes:Array.from(document.querySelectorAll('#keyScopes input:checked'),el=>el.value)})
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      if (data.key?.value) {
        showModalSuccess('modalApiKey',`Save this key now: ${data.key.value}`);
      }else showModalError('modalApiKey','Key not received. Check the key list before retrying.');
      nameInput.value = '';
      await loadKeys();
    } else {
      showModalError('modalApiKey', data.msg || 'Failed to create API key');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalApiKey', 'Network error. Please try again.');
  }
}

async function revokeKey(id) {
  if (!await Atlas.confirm('Are you sure you want to revoke this API key? This cannot be undone.')) return;

  try {
    const res = await fetch(`/api/dev/api-keys/${id}`, { method: 'DELETE' });
    const data = await res.json();

    if (data.success) {
      showToast('API key revoked successfully', 'success');
      await loadKeys();
    } else {
      showToast(data.msg || 'Failed to revoke key', 'error');
    }
  } catch {
    showToast('Network error. Please try again.', 'error');
  }
}

// ============================================
// IP ALLOWLIST
// ============================================

let ipList = [];

async function loadIPs() {
  const container = qs('#ipList');
  if (!container) return;

  container.innerHTML = `<div data-ui="s6c53a7ab">Loading...</div>`;

  try {
    const res = await fetch('/api/dev/ip-allowlist');
    const data = await res.json();

    if (!data.success) {
      container.innerHTML = `<div data-ui="s20565543">Failed to load IPs</div>`;
      return;
    }

    ipList = data.cidrs || [];
    renderIPTags();

    const count = qs('#ipCount');
    if (count) count.textContent = ipList.length;

  } catch (e) {
    console.error('Error loading IPs:', e);
    container.innerHTML = `<div data-ui="s20565543">Error loading IPs</div>`;
  }
}

function renderIPTags() {
  const container = qs('#ipList');
  if (!container) return;

  if (!ipList.length) {
    container.innerHTML = `<div data-ui="s53534a86">No IPs configured. Add IPs to restrict API access.</div>`;
    return;
  }

  container.innerHTML = ipList.map((ip, i) => `
    <div class="ip-tag">
      <span>${escapeHtml(ip)}</span>
      <button onclick="removeIP(${i})" title="Remove"><i class="bi bi-x"></i></button>
    </div>
  `).join('');
}

window.removeIP = function(index) {
  ipList.splice(index, 1);
  renderIPTags();
};

function addNewIP() {
  const input = qs('#newIP');
  const ip = input?.value.trim();

  qs('#modalIPs .modal-error')?.classList.remove('show');

  if (!ip) {
    showModalError('modalIPs', 'Please enter an IP address or CIDR');
    return;
  }

  const ipRegex = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;
  if (!ipRegex.test(ip)) {
    showModalError('modalIPs', 'Invalid IP format. Use: 192.168.1.1 or 192.168.1.0/24');
    return;
  }

  if (ipList.includes(ip)) {
    showModalError('modalIPs', 'This IP is already in the list');
    return;
  }

  ipList.push(ip);
  renderIPTags();
  input.value = '';
}

async function saveIPs() {
  const btn = qs('#btnSaveIPs');

  qs('#modalIPs .modal-error')?.classList.remove('show');
  qs('#modalIPs .modal-success')?.classList.remove('show');

  setLoading(btn, true, 'Saving...');

  try {
    const res = await fetch('/api/dev/ip-allowlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cidrs: ipList })
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      showModalSuccess('modalIPs', 'IP allowlist saved successfully!');
      confetti();

      const count = qs('#ipCount');
      if (count) count.textContent = ipList.length;

      setTimeout(() => closeModal('modalIPs'), 2000);
    } else {
      showModalError('modalIPs', data.msg || 'Failed to save IP allowlist');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalIPs', 'Network error. Please try again.');
  }
}

// ============================================
// WEBHOOKS
// ============================================

async function loadWebhooks() {
  const container = qs('#webhooksList');
  if (!container) return;

  container.innerHTML = `<div class="webhook-item" data-ui="s5ec96cd1">Loading...</div>`;

  try {
    const res = await fetch('/api/dev/webhooks');
    const data = await res.json();

    if (!data.success) {
      container.innerHTML = `<div class="webhook-item" data-ui="sfb9a466a">Failed to load webhooks</div>`;
      return;
    }

    if (!data.webhooks?.length) {
      container.innerHTML = `<div class="webhook-item" data-ui="s5ec96cd1">No webhooks configured yet. Create one above.</div>`;
      return;
    }

    container.innerHTML = data.webhooks.map(w => `
      <div class="webhook-item">
        <div class="webhook-url">${escapeHtml(w.url)}</div>
        <div class="webhook-events">
          ${(w.events || []).map(e => `<span class="webhook-event-tag">${escapeHtml(e)}</span>`).join('')}
        </div>
        <div class="webhook-actions">
          <button class="webhook-action-btn test" data-test-id="${w.id}"><i class="bi bi-lightning"></i> Test</button>
          <button class="webhook-action-btn delete" data-del-id="${w.id}"><i class="bi bi-trash"></i> Delete</button>
        </div>
      </div>
    `).join('');

    const count = qs('#webhooksCount');
    if (count) count.textContent = data.webhooks.length;

  } catch (e) {
    console.error('Error loading webhooks:', e);
    container.innerHTML = `<div class="webhook-item" data-ui="sfb9a466a">Error loading webhooks</div>`;
  }
}

function getSelectedEvents() {
  return qsa('.wh-event:checked').map(el => el.value);
}

async function createWebhook() {
  const urlInput = qs('#whUrl');
  const secretInput = qs('#whSecret');
  const url = urlInput?.value.trim();
  const events = getSelectedEvents();
  const secret = secretInput?.value.trim() || undefined;

  qs('#modalWebhook .modal-error')?.classList.remove('show');
  qs('#modalWebhook .modal-success')?.classList.remove('show');

  if (!url) {
    showModalError('modalWebhook', 'Please enter a webhook URL');
    return;
  }

  if (!/^https:\/\//i.test(url)) {
    showModalError('modalWebhook', 'Webhook URL must start with https://');
    return;
  }

  if (!events.length) {
    showModalError('modalWebhook', 'Please select at least one event');
    return;
  }

  const btn = qs('#btnCreateWebhook');
  setLoading(btn, true, 'Creating...');

  try {
    const res = await fetch('/api/dev/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, events, secret })
    });
    const data = await res.json();
    setLoading(btn, false);

    if (data.success) {
      showModalSuccess('modalWebhook', 'Save this signing secret now: '+data.secret);
      confetti();

      urlInput.value = '';
      secretInput.value = '';
      qsa('.wh-event').forEach(el => el.checked = false);

      await loadWebhooks();
    } else {
      showModalError('modalWebhook', data.msg || 'Failed to create webhook');
    }
  } catch {
    setLoading(btn, false);
    showModalError('modalWebhook', 'Network error. Please try again.');
  }
}

async function testWebhook(id) {
  showToast('Sending test webhook...', 'info');

  try {
    const res = await fetch('/api/dev/webhooks/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, event_type: 'transaction.status_changed' })
    });
    const data = await res.json();

    if (data.success && data.delivered) {
      showToast(`Test webhook delivered! Status: ${data.status}`, 'success');
    } else {
      showToast(`Test failed${data.status ? ` (${data.status})` : ''}`, 'error');
    }
  } catch {
    showToast('Failed to send test webhook', 'error');
  }
}

async function deleteWebhook(id) {
  if (!await Atlas.confirm('Are you sure you want to delete this webhook?')) return;

  try {
    const res = await fetch(`/api/dev/webhooks/${id}`, { method: 'DELETE' });
    const data = await res.json();

    if (data.success) {
      showToast('Webhook deleted successfully', 'success');
      await loadWebhooks();
    } else {
      showToast(data.msg || 'Failed to delete webhook', 'error');
    }
  } catch {
    showToast('Network error. Please try again.', 'error');
  }
}
