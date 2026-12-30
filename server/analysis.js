
const express = require('express');
const router = express.Router();
const axios = require('axios');
const { pool } = require('../db');

// ─── Provider ENV vars ────────────────────────────────────────────────────────
const EXO_API_URL = process.env.EXO_API_URL || 'https://exosupplier.com/api/v2';
const EXO_API_KEY = process.env.EXO_API_KEY;

const CK_USER_ID = process.env.CLUBKONNECT_USER_ID;
const CK_API_KEY = process.env.CLUBKONNECT_API_KEY;
const CK_BASE    = 'https://www.nellobytesystems.com';

const A247_BASE    = process.env.A247_BASE    || 'https://247api.com.ng/';
const A247_API_KEY = process.env.A247_API_KEY || '';

const AMAKSUB_CONTRACT_ID = process.env.AMAKSUB_CONTRACT_ID || ''; // VTU 3
const EXAMPIN_TOKEN       = process.env.EXAMPIN_TOKEN       || ''; // Exampin

// ─── Low balance alert threshold (NGN) ───────────────────────────────────────
const LOW_BALANCE_THRESHOLD = Number(process.env.LOW_BALANCE_THRESHOLD) || 5000;

// ─── Helper: safe float ───────────────────────────────────────────────────────
function safeFloat(val) {
  const n = parseFloat(val);
  return isNaN(n) ? 0 : n;
}

// ─── Helper: wrap each provider fetch safely ──────────────────────────────────
async function fetchBalance(name, role, fetchFn) {
  try {
    const { balance, currency, extra } = await fetchFn();
    return {
      name,
      role,
      balance:  safeFloat(balance),
      currency: currency || 'NGN',
      status:   'ok',
      low:      safeFloat(balance) < LOW_BALANCE_THRESHOLD,
      extra:    extra || null,
      error:    null
    };
  } catch (err) {
    console.warn(`[Analytics] ${name} balance error:`, err?.response?.data || err.message);
    return {
      name,
      role,
      balance:  0,
      currency: 'NGN',
      status:   'error',
      low:      true,
      extra:    null,
      error:    err?.response?.data?.message || err.message || 'Unknown error'
    };
  }
}

// ═══════════════════════════════════════════════════════
//  GET /admin/analytics
// ═══════════════════════════════════════════════════════
router.get('/', async (req, res) => {
  try {
    // ── Auth check ────────────────────────────────────────────────────────────
    if (!req.session.admin || req.session.admin.role !== 'admin') {
      return res.status(401).json({ success: false, msg: 'Unauthorized' });
    }

    // ── Fetch ALL provider balances in parallel ───────────────────────────────
    const [
      vtuResult,
      josseyResult,
      exoResult,
      ckResult,
      a247Result,
      amaksubResult,
      exampinResult
    ] = await Promise.all([

      // ── VTU.ng ──────────────────────────────────────────────────────────────
      fetchBalance('VTU.ng', 'vtu', async () => {
        if (!process.env.VTU_TOKEN) throw new Error('Missing VTU_TOKEN');
        const r = await axios.get('https://vtu.ng/wp-json/api/v2/balance', {
          headers: { Authorization: `Bearer ${process.env.VTU_TOKEN}` },
          timeout: 10000
        });
        return { balance: r.data?.data?.balance, currency: 'NGN' };
      }),

      // ── Jossey VTU ───────────────────────────────────────────────────────────
      fetchBalance('Jossey VTU', 'vtu', async () => {
        if (!process.env.DATAVTU_KEY) throw new Error('Missing DATAVTU_KEY');
        const r = await axios.get('https://jossyfeydataservices.com.ng/api/balance', {
          headers: { Authorization: `Token ${process.env.DATAVTU_KEY}` },
          timeout: 10000
        });
        return { balance: r.data?.data?.funds, currency: 'NGN' };
      }),

      // ── EXO Supplier ─────────────────────────────────────────────────────────
      fetchBalance('EXO Supplier', 'vtu', async () => {
        if (!EXO_API_KEY) throw new Error('Missing EXO_API_KEY');
        const payload = new URLSearchParams({ key: EXO_API_KEY, action: 'balance' });
        const r = await axios.post(EXO_API_URL, payload.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 10000
        });
        return {
          balance:  r.data?.balance,
          currency: r.data?.currency || 'NGN'
        };
      }),

      // ── ClubKonnect ──────────────────────────────────────────────────────────
      fetchBalance('ClubKonnect', 'vtu', async () => {
        if (!CK_USER_ID || !CK_API_KEY) throw new Error('Missing ClubKonnect credentials');
        const r = await axios.get(`${CK_BASE}/APIWalletBalanceV1.asp`, {
          params:  { UserID: CK_USER_ID, APIKey: CK_API_KEY },
          timeout: 10000
        });
        let balance = 0;
        if (typeof r.data === 'string') {
          const n = parseFloat(r.data);
          if (isNaN(n)) throw new Error(`ClubKonnect response: ${r.data}`);
          balance = n;
        } else {
          balance = r.data?.balance ?? 0;
        }
        return { balance, currency: 'NGN' };
      }),

      // ── 247API ───────────────────────────────────────────────────────────────
      fetchBalance('247API', 'vtu', async () => {
        if (!A247_API_KEY) throw new Error('Missing A247_API_KEY');
        const r = await axios.get(`${A247_BASE}/api/user`, {
          headers: {
            Authorization: `Token ${A247_API_KEY}`,
            Accept:        'application/json'
          },
          timeout: 10000
        });
        const data   = r.data || {};
        const wallet = data.wallet ?? data.user?.wallet ?? 0;
        return {
          balance:  wallet,
          currency: 'NGN',
          extra:    { user: data.user || null }
        };
      }),

      // ── Amaksub — VTU 3 ──────────────────────────────────────────────────────
      fetchBalance('Amaksub', 'VTU 3', async () => {
        if (!AMAKSUB_CONTRACT_ID) throw new Error('Missing AMAKSUB_CONTRACT_ID');
        const r = await axios.post(
          'https://api.amaksub.com/Info',
          {},
          {
            headers: {
              'x-contract-id': AMAKSUB_CONTRACT_ID,
              'Content-Type':  'application/json'
            },
            timeout: 10000
          }
        );
        if (r.data?.status === 'error') {
          throw new Error(r.data?.message || 'Amaksub error');
        }
        return {
          balance:  r.data?.balance,
          currency: r.data?.currency || 'NGN'
        };
      }),

      // ── Exampin (NaijaResultPins) ─────────────────────────────────────────────
      fetchBalance('Exampin', 'exampin', async () => {
        if (!EXAMPIN_TOKEN) throw new Error('Missing EXAMPIN_TOKEN');
        const r = await axios.get('https://www.naijaresultpins.com/api/v1/account', {
          headers: {
            Authorization:  `Bearer ${EXAMPIN_TOKEN}`,
            'Content-Type': 'application/json'
          },
          timeout: 10000
        });
        const data = Array.isArray(r.data) ? r.data[0] : r.data;
        if (!data) throw new Error('Empty response from Exampin');
        return {
          balance:  data.wallet_balance,
          currency: 'NGN',
          extra: {
            firstname: data.firstname || null,
            lastname:  data.lastname  || null
          }
        };
      })

    ]);

    // ── Build providers summary ───────────────────────────────────────────────
    const providers = [
      vtuResult,
      josseyResult,
      exoResult,
      ckResult,
      a247Result,
      amaksubResult,
      exampinResult
    ];

    const totalProviderFunds = providers.reduce((sum, p) => sum + p.balance, 0);

    const lowBalanceAlerts = providers
      .filter(p => p.low || p.status === 'error')
      .map(p => ({
        provider: p.name,
        role:     p.role,
        balance:  p.balance,
        status:   p.status,
        error:    p.error || null
      }));

    // ── DB queries — all from "transactions" table — all in parallel ──────────
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      totalBalanceRes,
      depositsRes,
      trxStatusRes,
      topUsersRes,
      totalUsersRes,
      newUsersRes,
      activeUsersRes,
      categoryStatusRes,
      revenueRes,
      totalTxnTodayRes
    ] = await Promise.all([

      // Total user wallet balance
      pool.query(
        'SELECT COALESCE(SUM(balance::numeric), 0) AS total FROM users'
      ),

      // Today deposits
      pool.query(
        `SELECT
           COUNT(*)                          AS count,
           COALESCE(SUM(amount::numeric), 0) AS total
         FROM transactions
         WHERE type = $1
           AND created_at >= $2`,
        ['deposit', today]
      ),

      // Transaction status breakdown (all time)
      pool.query(
        `SELECT status, COUNT(*) AS count
         FROM transactions
         GROUP BY status`
      ),

      // Top 5 users by balance
      pool.query(
        `SELECT full_name, balance::numeric AS balance
         FROM users
         ORDER BY balance DESC
         LIMIT 5`
      ),

      // Total registered users
      pool.query(
        'SELECT COUNT(*) AS count FROM users'
      ),

      // New users today
      pool.query(
        `SELECT COUNT(*) AS count
         FROM users
         WHERE created_at >= $1`,
        [today]
      ),

      // Active users — transacted in last 7 days
      pool.query(
        `SELECT COUNT(DISTINCT uid) AS count
         FROM transactions
         WHERE created_at >= NOW() - INTERVAL '7 days'`
      ),

      // Orders by product (service_id) + status — today
      // Using service_id as category since there's no category column
      pool.query(
        `SELECT
           COALESCE(service_id, product, 'unknown') AS category,
           status,
           COUNT(*) AS count
         FROM transactions
         WHERE type != 'deposit'
           AND created_at >= $1
         GROUP BY category, status`,
        [today]
      ),

      // Revenue today — completed transactions only
      pool.query(
        `SELECT COALESCE(SUM(amount_charged::numeric), 0) AS total
         FROM transactions
         WHERE status IN ('completed-api', 'success', 'delivered', 'completed')
           AND type != 'deposit'
           AND created_at >= $1`,
        [today]
      ),

      // Total transactions today (excluding deposits)
      pool.query(
        `SELECT COUNT(*) AS count
         FROM transactions
         WHERE type != 'deposit'
           AND created_at >= $1`,
        [today]
      )

    ]);

    // ── Process DB results ────────────────────────────────────────────────────
    const totalUserBalance = safeFloat(totalBalanceRes.rows[0]?.total);

    const todayDeposits = {
      count: parseInt(depositsRes.rows[0]?.count, 10) || 0,
      total: safeFloat(depositsRes.rows[0]?.total)
    };

    // Transaction status map
    const trxStats = trxStatusRes.rows.reduce((acc, row) => {
      acc[row.status] = parseInt(row.count, 10);
      return acc;
    }, {});

    const topUsers = topUsersRes.rows.map(u => ({
      full_name: u.full_name,
      balance:   safeFloat(u.balance)
    }));

    const userStats = {
      total:              parseInt(totalUsersRes.rows[0]?.count,  10) || 0,
      new_today:          parseInt(newUsersRes.rows[0]?.count,    10) || 0,
      active_last_7_days: parseInt(activeUsersRes.rows[0]?.count, 10) || 0
    };

    // Order breakdown by category (service_id or product)
    const orderBreakdown = {};
    for (const row of categoryStatusRes.rows) {
      const cat = row.category || 'unknown';
      // Simplify category name for display
      const displayCat = cat
        .replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());

      if (!orderBreakdown[displayCat]) {
        orderBreakdown[displayCat] = {};
      }
      orderBreakdown[displayCat][row.status] = parseInt(row.count, 10);
    }

    const todayRevenue     = safeFloat(revenueRes.rows[0]?.total);
    const totalOrdersToday = parseInt(totalTxnTodayRes.rows[0]?.count, 10) || 0;

    // ── Cache 60 seconds ──────────────────────────────────────────────────────
    res.setHeader('Cache-Control', 'private, max-age=60');

    // ── Final response ────────────────────────────────────────────────────────
    return res.json({
      success: true,

      // ── Provider balances (full detail) ──────────────────────────────────────
      providers,
      totalProviderFunds,
      lowBalanceAlerts,
      alerts: {
        lowBalanceCount: lowBalanceAlerts.length,
        threshold:       LOW_BALANCE_THRESHOLD,
        hasIssues:       lowBalanceAlerts.length > 0
      },

      // ── Legacy fields — keeps old dashboard working ───────────────────────────
      vtuBalance:     vtuResult.balance,
      josseyBalance:  josseyResult.balance,
      exoBalance:     exoResult.balance,
      exoCurrency:    exoResult.currency || 'NGN',
      ckBalance:      ckResult.balance,
      a247: {
        wallet: a247Result.balance,
        user:   a247Result.extra?.user || null
      },
      amaksubBalance: amaksubResult.balance,  // VTU 3
      exampinBalance: exampinResult.balance,  // Exampin

      // ── User stats ────────────────────────────────────────────────────────────
      totalUserBalance,
      userStats,
      topUsers,

      // ── Transaction stats ─────────────────────────────────────────────────────
      transactions: trxStats,

      // ── Deposit stats ─────────────────────────────────────────────────────────
      todayDeposits,

      // ── Order stats (from transactions table) ──────────────────────────────────
      totalOrdersToday,
      todayRevenue,
      orderBreakdown
    });

  } catch (err) {
    console.error('[Admin Analytics] Unhandled error:', err);
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
