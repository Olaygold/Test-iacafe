const express = require('express');
const router = express.Router();
const axios = require('axios');
const { pool } = require('../db');

// ─── Provider ENV vars ────────────────────────────────────────────────────────
const EXO_API_URL = process.env.EXO_API_URL || 'https://exosupplier.com/api/v2';
const EXO_API_KEY = process.env.EXO_API_KEY;

const A247_BASE = 'https://247api.com.ng';
const A247_API_KEY = process.env.A247_API_KEY || process.env.API_247_API_KEY || '';
const EXAMPIN_TOKEN = process.env.EXAMPIN_TOKEN || ''; // Exampin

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
    if (balance == null || String(balance).trim() === '' || !Number.isFinite(Number(balance)))
      throw Error('Unconfirmed wallet');
    return {
      name,
      role,
      balance: safeFloat(balance),
      currency: currency || 'NGN',
      status: 'ok',
      low: safeFloat(balance) < LOW_BALANCE_THRESHOLD,
      extra: extra || null,
      error: null,
    };
  } catch (err) {
    console.warn(`[Analytics] ${name} balance error:`, err.code || 'unavailable');
    return {
      name,
      role,
      balance: null,
      currency: 'NGN',
      status: 'error',
      low: true,
      extra: null,
      error: 'Balance unavailable',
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
    const [exoResult, a247Result, amaksubResult, exampinResult] = await Promise.all([
      // ── EXO Supplier ─────────────────────────────────────────────────────────
      fetchBalance('EXO Supplier', 'vtu', async () => {
        if (!EXO_API_KEY) throw new Error('Missing EXO_API_KEY');
        const payload = new URLSearchParams({ key: EXO_API_KEY, action: 'balance' });
        const r = await axios.post(EXO_API_URL, payload.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          maxRedirects: 0,
          timeout: 10000,
        });
        return {
          balance: r.data?.balance,
          currency: r.data?.currency || 'NGN',
        };
      }),

      // ── 247API ───────────────────────────────────────────────────────────────
      fetchBalance('247API', 'vtu', async () => {
        if (!A247_API_KEY) throw new Error('Missing A247_API_KEY');
        const r = await axios.get(`${A247_BASE}/api/user`, {
          headers: {
            Authorization: `Token ${A247_API_KEY}`,
            Accept: 'application/json',
          },
          maxRedirects: 0,
          timeout: 10000,
        });
        const data = r.data || {};
        const wallet = data.wallet ?? data.user?.wallet;
        return {
          balance: wallet,
          currency: 'NGN',
          extra: { user: data.user?.name ? { name: data.user.name } : null },
        };
      }),

      // ── Amaksub — VTU 3 ──────────────────────────────────────────────────────
      fetchBalance('2FAST', 'VTU 3', async () => {
        const fast = require('../lib/twofast');
        if (fast.key()) {
          const { data } = await axios.get(fast.base + '/get-wallet-balance', {
            headers: { Authorization: 'Bearer ' + fast.key() },
            maxRedirects: 0,
            timeout: 10000,
          });
          if (data.status !== 'success' || !Number.isFinite(Number(data.balance)))
            throw Error('Balance unavailable');
          return { balance: data.balance, currency: 'NGN' };
        }
        throw Error('Missing TWOFAST_API_KEY');
      }),

      // ── Exampin (NaijaResultPins) ─────────────────────────────────────────────
      fetchBalance('Exampin', 'exampin', async () => {
        if (!EXAMPIN_TOKEN) throw new Error('Missing EXAMPIN_TOKEN');
        const r = await axios.get('https://www.naijaresultpins.com/api/v1/account', {
          headers: {
            Authorization: `Bearer ${EXAMPIN_TOKEN}`,
            'Content-Type': 'application/json',
          },
          maxRedirects: 0,
          timeout: 10000,
        });
        const data = Array.isArray(r.data) ? r.data[0] : r.data;
        if (!data) throw new Error('Empty response from Exampin');
        return {
          balance: data.wallet_balance,
          currency: 'NGN',
          extra: {
            firstname: data.firstname || null,
            lastname: data.lastname || null,
          },
        };
      }),
    ]);

    // ── Build providers summary ───────────────────────────────────────────────
    const providers = [exoResult, a247Result, amaksubResult, exampinResult];

    const totalProviderFunds = providers
      .filter((p) => p.status === 'ok' && p.currency === 'NGN')
      .reduce((sum, p) => sum + p.balance, 0);

    const lowBalanceAlerts = providers
      .filter((p) => p.low || p.status === 'error')
      .map((p) => ({
        provider: p.name,
        role: p.role,
        balance: p.balance,
        status: p.status,
        error: p.error || null,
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
      totalTxnTodayRes,
    ] = await Promise.all([
      // Total user wallet balance
      pool.query('SELECT COALESCE(SUM(balance::numeric), 0) AS total FROM users'),

      // Today deposits
      pool.query(
        `SELECT
           COUNT(*)                          AS count,
           COALESCE(SUM(amount::numeric), 0) AS total
         FROM transactions
         WHERE type = $1
           AND created_at >= $2`,
        ['deposit', today],
      ),

      // Transaction status breakdown (all time)
      pool.query(
        `SELECT status, COUNT(*) AS count
         FROM transactions
         GROUP BY status`,
      ),

      // Top 5 users by balance
      pool.query(
        `SELECT full_name, balance::numeric AS balance
         FROM users
         ORDER BY balance DESC
         LIMIT 5`,
      ),

      // Total registered users
      pool.query('SELECT COUNT(*) AS count FROM users'),

      // New users today
      pool.query(
        `SELECT COUNT(*) AS count
         FROM users
         WHERE created_at >= $1`,
        [today],
      ),

      // Active users — transacted in last 7 days
      pool.query(
        `SELECT COUNT(DISTINCT uid) AS count
         FROM transactions
         WHERE created_at >= NOW() - INTERVAL '7 days'`,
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
        [today],
      ),

      // Revenue today — completed transactions only
      pool.query(
        `SELECT COALESCE(SUM(amount_charged::numeric), 0) AS total
         FROM transactions
         WHERE status IN ('completed-api', 'success', 'delivered', 'completed')
           AND type != 'deposit'
           AND created_at >= $1`,
        [today],
      ),

      // Total transactions today (excluding deposits)
      pool.query(
        `SELECT COUNT(*) AS count
         FROM transactions
         WHERE type != 'deposit'
           AND created_at >= $1`,
        [today],
      ),
    ]);

    // ── Process DB results ────────────────────────────────────────────────────
    const totalUserBalance = safeFloat(totalBalanceRes.rows[0]?.total);

    const todayDeposits = {
      count: parseInt(depositsRes.rows[0]?.count, 10) || 0,
      total: safeFloat(depositsRes.rows[0]?.total),
    };

    // Transaction status map
    const trxStats = trxStatusRes.rows.reduce((acc, row) => {
      acc[row.status] = parseInt(row.count, 10);
      return acc;
    }, {});

    const topUsers = topUsersRes.rows.map((u) => ({
      full_name: u.full_name,
      balance: safeFloat(u.balance),
    }));

    const userStats = {
      total: parseInt(totalUsersRes.rows[0]?.count, 10) || 0,
      new_today: parseInt(newUsersRes.rows[0]?.count, 10) || 0,
      active_last_7_days: parseInt(activeUsersRes.rows[0]?.count, 10) || 0,
    };

    // Order breakdown by category (service_id or product)
    const orderBreakdown = {};
    for (const row of categoryStatusRes.rows) {
      const cat = row.category || 'unknown';
      // Simplify category name for display
      const displayCat = cat.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

      if (!orderBreakdown[displayCat]) {
        orderBreakdown[displayCat] = {};
      }
      orderBreakdown[displayCat][row.status] = parseInt(row.count, 10);
    }

    const todayRevenue = safeFloat(revenueRes.rows[0]?.total);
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
        threshold: LOW_BALANCE_THRESHOLD,
        hasIssues: lowBalanceAlerts.length > 0,
      },

      // ── Legacy fields — keeps old dashboard working ───────────────────────────
      exoBalance: exoResult.balance,
      exoCurrency: exoResult.currency || 'NGN',
      a247: {
        wallet: a247Result.balance,
        user: a247Result.extra?.user || null,
      },
      amaksubBalance: amaksubResult.balance, // VTU 3
      exampinBalance: exampinResult.balance, // Exampin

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
      orderBreakdown,
    });
  } catch (err) {
    console.error('[Admin Analytics] Unhandled error:', err);
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
