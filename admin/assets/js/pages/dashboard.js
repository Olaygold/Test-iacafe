/* IA-Café Admin • Dashboard Page JS
   - Fetches /api/admin/analysis
   - Renders KPIs, chart, top users
   - Quick search + auto refresh
*/

(() => {
  let chart = null;
  let timer = null;

  const fmtMoney = (n) =>
    Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function $(id) {
    return document.getElementById(id);
  }

  function removeSkeletons() {
    [
      'vtuBalance','josseyBalance','exoBalance','exoCurrency','ckBalance',
      'totalUserBalance','todayCount','todayTotal'
    ].forEach(id => {
      const el = $(id);
      if (el) el.classList.remove('skeleton');
    });
  }

  function renderChart(data) {
    const succ = data.transactions?.SUCCESS ?? data.transactions?.Success ?? 0;
    const pend = data.transactions?.PENDING ?? data.transactions?.Pending ?? 0;
    const fail = data.transactions?.FAILED  ?? data.transactions?.Failed  ?? 0;

    $('succCount').textContent = succ;
    $('pendCount').textContent = pend;
    $('failCount').textContent = fail;

    const ctx = document.getElementById('statusChart');
    if (!ctx || typeof Chart === 'undefined') return;

    if (chart) chart.destroy();
    chart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: ['Success', 'Pending', 'Failed'],
        datasets: [{
          data: [succ, pend, fail],
          backgroundColor: ['#22c55e', '#f59e0b', '#ef4444'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#e5e7eb'
            }
          }
        }
      }
    });
  }

  function fillTopUsers(list) {
    const body = $('topUsers');
    if (!body) return;

    if (!list || list.length === 0) {
      body.innerHTML = '<tr><td colspan="2" class="muted">No users</td></tr>';
      return;
    }

    body.innerHTML = list.map(u => `
      <tr>
        <td>${String(u.full_name || '—').replace(/</g,'&lt;')}</td>
        <td>${fmtMoney(u.balance)}</td>
      </tr>
    `).join('');
  }

  async function loadAnalysis(showToast = false) {
    try {
      const health = $('health');
      if (health) health.textContent = 'Checking…';

      const { ok, status, data } = await window.Admin.fetchJSON('/api/admin/analysis', { cache: 'no-store' });

      if (!ok) {
        if (status === 401) {
          if (health) health.textContent = 'Unauthorized';
          setTimeout(() => location.href = '/admin?error=' + encodeURIComponent('Please login first'), 800);
          return;
        }
        if (health) health.textContent = 'Error';
        return;
      }
      if (!data?.success) {
        if (health) health.textContent = 'Error';
        return;
      }

      removeSkeletons();

      // KPIs
      $('vtuBalance').textContent        = fmtMoney(data.vtuBalance);
      $('josseyBalance').textContent     = fmtMoney(data.josseyBalance);
      $('exoBalance').textContent        = fmtMoney(data.exoBalance);
      $('exoCurrency').textContent       = String(data.exoCurrency || 'USD').toUpperCase();
      $('ckBalance').textContent         = fmtMoney(data.ckBalance);
      $('totalUserBalance').textContent  = fmtMoney(data.totalUserBalance);
      $('todayCount').textContent        = data.todayDeposits?.count ?? 0;
      $('todayTotal').textContent        = fmtMoney(data.todayDeposits?.total ?? 0);
      $('lastUpdated').textContent       = 'Updated ' + new Date().toLocaleTimeString();

      // Chart + table
      renderChart(data);
      fillTopUsers(data.topUsers);

      if ($('health')) $('health').textContent = 'OK';
      if (showToast) window.Admin.toast('Refreshed');
    } catch (e) {
      console.error(e);
      if ($('health')) $('health').textContent = 'Network error';
    }
  }

  function bindEvents() {
    const quickGo = $('quickGo');
    if (quickGo && !quickGo.dataset.bound) {
      quickGo.addEventListener('click', () => {
        const v = ($('quickText')?.value || '').trim();
        if (!v) return;
        if (/^A\d+/i.test(v)) location.href = '/admin/user?uid=' + encodeURIComponent(v);
        else location.href = '/admin/transactions?request_id=' + encodeURIComponent(v);
      });
      quickGo.dataset.bound = '1';
    }

    const refreshBtn = $('refreshBtn');
    if (refreshBtn && !refreshBtn.dataset.bound) {
      refreshBtn.addEventListener('click', () => loadAnalysis(true));
      refreshBtn.dataset.bound = '1';
    }

    const auto = $('autoRefresh');
    if (auto && !auto.dataset.bound) {
      auto.addEventListener('change', (e) => {
        if (e.target.checked) {
          loadAnalysis();
          timer = setInterval(() => loadAnalysis(true), 30000);
        } else if (timer) {
          clearInterval(timer);
          timer = null;
        }
      });
      auto.dataset.bound = '1';
    }

    window.addEventListener('beforeunload', () => {
      if (timer) clearInterval(timer);
    });
  }

  async function init() {
    // Wait for Admin core (menu + theme) to be ready
    await window.Admin.ready;

    // Ensure active link highlighting
    window.Admin.setActive(location.pathname);

    // Bind page events
    bindEvents();

    // Initial load
    loadAnalysis();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
