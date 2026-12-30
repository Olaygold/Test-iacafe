
// admin/assets/js/admin-dashboard.js
(function () {
  // ─── Helpers ──────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  const fmtMoney = (n) =>
    Number(n || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

  const fmtNum = (n) => Number(n || 0).toLocaleString();

  function setEl(id, value) {
    const el = $(id);
    if (!el) return;
    el.classList.remove('skeleton');
    el.textContent = value;
  }

  function setMoney(id, value) {
    setEl(id, fmtMoney(value));
  }

  function setDot(id, status) {
    const el = $(id);
    if (!el) return;
    el.classList.remove('ok', 'error', 'low');
    if (status === 'error')     el.classList.add('error');
    else if (status === 'low')  el.classList.add('low');
    else                        el.classList.add('ok');
  }

  // ─── Chart instance ───────────────────────────────────────────────────────
  let chart;

  // ─── Render donut chart ────────────────────────────────────────────────────
  function renderChart(data) {
    const trx = data.transactions || {};

    // Normalize — handle any casing from backend
    const succ = trx['completed-api'] || trx['SUCCESS']    || trx['Success']    || trx['success']    || 0;
    const pend = trx['pending']       || trx['PENDING']    || trx['Pending']    || 0;
    const fail = trx['failed']        || trx['FAILED']     || trx['Failed']     || trx['refunded']   || 0;
    const proc = trx['processing-api']|| trx['PROCESSING'] || trx['Processing'] || trx['processing'] || 0;

    setEl('succCount', fmtNum(succ));
    setEl('pendCount', fmtNum(pend));
    setEl('failCount', fmtNum(fail));
    setEl('procCount', fmtNum(proc));

    const ctx = document.getElementById('statusChart');
    if (!ctx || typeof Chart === 'undefined') return;

    if (chart) chart.destroy();

    chart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: ['Success', 'Pending', 'Failed', 'Processing'],
        datasets: [{
          data: [succ, pend, fail, proc],
          backgroundColor: ['#22c55e', '#f59e0b', '#ef4444', '#3b82f6'],
          borderWidth: 0,
          hoverOffset: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '60%',
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              padding: 14,
              usePointStyle: true,
              pointStyleWidth: 10,
              color: getComputedStyle(document.documentElement)
                .getPropertyValue('--text').trim() || '#e5e7eb'
            }
          }
        }
      }
    });
  }

  // ─── Top users table ───────────────────────────────────────────────────────
  function fillTopUsers(list) {
    const tbody = $('topUsers');
    if (!tbody) return;

    if (!list || list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="muted" style="text-align:center;">No users found</td></tr>';
      return;
    }

    tbody.innerHTML = list.map((u, i) => `
      <tr>
        <td style="font-weight:700; color: var(--muted);">${i + 1}</td>
        <td>${String(u.full_name || '—').replace(/</g, '&lt;')}</td>
        <td style="font-weight:700;">₦${fmtMoney(u.balance)}</td>
      </tr>
    `).join('');
  }

  // ─── Order breakdown table ─────────────────────────────────────────────────
  function fillOrderBreakdown(breakdown) {
    const tbody = $('orderBreakdownBody');
    if (!tbody) return;

    if (!breakdown || Object.keys(breakdown).length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color: var(--muted);">No orders today</td></tr>';
      return;
    }

    const rows = [];

    for (const [category, statuses] of Object.entries(breakdown)) {
      const completed  = statuses['completed-api']  || statuses['success']    || 0;
      const processing = statuses['processing-api'] || statuses['processing'] || 0;
      const failed     = statuses['failed']         || statuses['refunded']   || 0;
      const total      = completed + processing + failed;

      const displayCat = category.charAt(0).toUpperCase() + category.slice(1);

      rows.push(`
        <tr>
          <td style="font-weight:600;">${displayCat}</td>
          <td><span class="badge ok">${fmtNum(completed)}</span></td>
          <td><span class="badge info">${fmtNum(processing)}</span></td>
          <td><span class="badge danger">${fmtNum(failed)}</span></td>
          <td style="font-weight:700;">${fmtNum(total)}</td>
        </tr>
      `);
    }

    tbody.innerHTML = rows.join('');
  }

  // ─── Low balance alert banner ──────────────────────────────────────────────
  function showAlerts(data) {
    const banner = $('alertBanner');
    const list   = $('alertList');
    if (!banner || !list) return;

    const alerts = data.lowBalanceAlerts || [];

    if (alerts.length === 0) {
      banner.classList.remove('show');
      return;
    }

    const lines = alerts.map(a => {
      const icon = a.status === 'error' ? '🔴' : '🟡';
      const bal  = a.status === 'error'
        ? 'Connection failed'
        : `₦${fmtMoney(a.balance)}`;
      return `${icon} <strong>${a.provider}</strong> — ${bal}`;
    });

    list.innerHTML = lines.join(' &nbsp;|&nbsp; ');
    banner.classList.add('show');
  }

  // ─── Provider status dots ──────────────────────────────────────────────────
  function updateProviderDots(providers) {
    if (!providers || !Array.isArray(providers)) return;

    // Map provider name to dot element id
    const dotMap = {
      'VTU.ng':       'vtuDot',
      'Jossey VTU':   'josseyDot',
      'EXO Supplier': 'exoDot',
      'ClubKonnect':  'ckDot',
      '247API':       'a247Dot',
      'Amaksub':      'amaksubDot',
      'Exampin':      'exampinDot'
    };

    for (const p of providers) {
      const dotId = dotMap[p.name];
      if (!dotId) continue;

      if (p.status === 'error')  setDot(dotId, 'error');
      else if (p.low)            setDot(dotId, 'low');
      else                       setDot(dotId, 'ok');
    }
  }

  // ─── Main data loader ─────────────────────────────────────────────────────
  async function loadAnalysis(showToast = false) {
    const health = $('health');

    try {
      if (health) health.textContent = 'Loading…';

      const r = await fetch('/api/admin/analysis', { credentials: 'include' });

      if (!r.ok) {
        if (health) health.textContent = r.status === 401 ? 'Unauthorized' : `Error ${r.status}`;
        if (r.status === 401) {
          setTimeout(() => {
            location.href = '/admin?error=' + encodeURIComponent('Session expired, please login');
          }, 800);
        }
        return;
      }

      const data = await r.json();
      if (!data.success) {
        if (health) health.textContent = 'API Error';
        return;
      }

      // ── Provider balances ──────────────────────────────────────────────────
      setMoney('vtuBalance',         data.vtuBalance);
      setMoney('josseyBalance',      data.josseyBalance);
      setMoney('exoBalance',         data.exoBalance);
      setMoney('ckBalance',          data.ckBalance);
      setMoney('a247Wallet',         data.a247?.wallet);
      setMoney('amaksubBalance',     data.amaksubBalance);
      setMoney('exampinBalance',     data.exampinBalance);
      setMoney('totalProviderFunds', data.totalProviderFunds);

      // EXO currency
      setEl('exoCurrency', String(data.exoCurrency || 'NGN').toUpperCase());

      // 247API user name
      setEl('a247Name', data.a247?.user?.name || '—');

      // Provider status dots
      updateProviderDots(data.providers);

      // ── Platform stats ─────────────────────────────────────────────────────
      setMoney('totalUserBalance2',  data.totalUserBalance);
      setEl('totalUsersCount',       fmtNum(data.userStats?.total));
      setEl('newUsersToday',         fmtNum(data.userStats?.new_today));
      setEl('activeUsers7d',         fmtNum(data.userStats?.active_last_7_days));
      setMoney('todayRevenueBox',    data.todayRevenue);
      setEl('totalOrdersBox',        fmtNum(data.totalOrdersToday));
      setEl('depositsCountBox',      fmtNum(data.todayDeposits?.count));
      setMoney('depositsTotalBox',   data.todayDeposits?.total);

      // ── Last updated ───────────────────────────────────────────────────────
      setEl('lastUpdated', 'Updated ' + new Date().toLocaleTimeString());

      // ── Charts & tables ────────────────────────────────────────────────────
      renderChart(data);
      fillTopUsers(data.topUsers);
      fillOrderBreakdown(data.orderBreakdown);

      // ── Alerts ─────────────────────────────────────────────────────────────
      showAlerts(data);

      // ── Health status ──────────────────────────────────────────────────────
      if (health) health.textContent = 'OK ✓';

      // ── Toast ──────────────────────────────────────────────────────────────
      if (showToast && typeof window.toast === 'function') {
        window.toast('Dashboard refreshed ✓');
      }

    } catch (e) {
      console.error('[Dashboard] Load error:', e);
      if (health) health.textContent = 'Network error';
    }
  }

  // ─── Quick search ──────────────────────────────────────────────────────────
  function bindSearch() {
    const input = $('quickText');
    const btn   = $('quickGo');
    if (!input || !btn) return;

    function doSearch() {
      const v = input.value.trim();
      if (!v) return;
      if (/^A\d+/i.test(v)) {
        location.href = '/admin/user?uid=' + encodeURIComponent(v);
      } else if (v.includes('@')) {
        location.href = '/admin/user?email=' + encodeURIComponent(v);
      } else {
        location.href = '/admin/transactions?request_id=' + encodeURIComponent(v);
      }
    }

    btn.onclick = doSearch;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch();
    });
  }

  // ─── Refresh controls ─────────────────────────────────────────────────────
  function bindRefresh() {
    const btn = $('refreshBtn');
    if (btn) {
      btn.onclick = () => {
        btn.disabled = true;
        btn.textContent = '⟳ Loading…';
        loadAnalysis(true).finally(() => {
          btn.disabled = false;
          btn.textContent = '⟳ Refresh';
        });
      };
    }

    const chk = $('autoRefresh');
    if (!chk) return;

    let timer = null;

    chk.onchange = (e) => {
      if (e.target.checked) {
        loadAnalysis();
        timer = setInterval(() => loadAnalysis(true), 30000);
      } else {
        if (timer) { clearInterval(timer); timer = null; }
      }
    };
  }

  // ─── Theme toggle ──────────────────────────────────────────────────────────
  function bindTheme() {
    const btn = $('themeBtn2');
    if (!btn) return;

    btn.onclick = () => {
      const html  = document.documentElement;
      const theme = html.getAttribute('data-theme');
      const next  = theme === 'dark' ? 'light' : 'dark';
      html.setAttribute('data-theme', next);
      btn.textContent = next === 'dark' ? '🌙' : '☀️';
      try { localStorage.setItem('admin-theme', next); } catch {}
    };

    // Restore saved theme
    try {
      const saved = localStorage.getItem('admin-theme');
      if (saved) {
        document.documentElement.setAttribute('data-theme', saved);
        btn.textContent = saved === 'dark' ? '🌙' : '☀️';
      }
    } catch {}
  }

  // ─── Init ──────────────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', () => {
    bindSearch();
    bindRefresh();
    bindTheme();
    loadAnalysis();
  });

})();
