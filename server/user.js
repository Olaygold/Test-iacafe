
// server/user.js — Admin Users API
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');

// Create a pool (same style as your other routers)

// Middleware: require admin session
function requireAdmin(req, res, next) {
  if (['customers','edit'].includes(req.staffGrant)) return next();

  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// Helpers
function allowSort(sort, allowed) {
  const [col, dirRaw] = String(sort || '').split(':');
  const column = allowed.includes(col) ? col : allowed[0];
  const dir = (dirRaw || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  return { column, dir };
}
function paged(query) {
  const page = Math.max(1, parseInt(query.page || '1', 10));
  const pageSize = Math.min(200, Math.max(1, parseInt(query.pageSize || '20', 10)));
  const offset = (page - 1) * pageSize;
  return { page, pageSize, offset };
}

// GET /api/admin/users — list
router.get('/', requireAdmin, async (req, res) => {
  const { q, is_verified, is_locked, min_balance, max_balance, date_from, date_to } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at', 'balance', 'full_name', 'uid', 'email']);

  const conds = [];
  const params = [];

  if (q) {
    params.push(`%${q}%`);
    conds.push(`(uid ILIKE $${params.length} OR full_name ILIKE $${params.length} OR email ILIKE $${params.length} OR phone ILIKE $${params.length})`);
  }
  if (is_verified === 'true' || is_verified === 'false') { params.push(is_verified === 'true'); conds.push(`is_verified = $${params.length}`); }
  if (is_locked === 'true' || is_locked === 'false') { params.push(is_locked === 'true'); conds.push(`is_locked = $${params.length}`); }
  if (min_balance) { params.push(min_balance); conds.push(`balance >= $${params.length}`); }
  if (max_balance) { params.push(max_balance); conds.push(`balance <= $${params.length}`); }
  if (date_from) { params.push(date_from); conds.push(`created_at >= $${params.length}`); }
  if (date_to) { params.push(date_to); conds.push(`created_at <= $${params.length}`); }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const fields = `
    uid, full_name, email, phone, balance, is_admin, is_verified, is_locked, phone_locked, api_discount_percent, created_at
  `;

  try {
    const totalSql = `SELECT COUNT(*)::int AS count FROM public.users ${where}`;
    const dataSql = `
      SELECT ${fields}
      FROM public.users
      ${where}
      ORDER BY ${column} ${dir}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const [totalRes, dataRes] = await Promise.all([
      pool.query(totalSql, params),
      pool.query(dataSql, [...params, pageSize, offset])
    ]);

    res.json({
      success: true,
      data: dataRes.rows,
      page, pageSize,
      total: totalRes.rows[0].count
    });
  } catch (e) {
    console.error('List users error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch users' });
  }
});

// GET /api/admin/users/:uid — detail + stats
router.get('/:uid', requireAdmin, async (req, res) => {
  const uid = req.params.uid;
  try {
    const userRes = await pool.query(
      `SELECT uid, full_name, email, phone, balance, is_admin, is_verified, is_locked, phone_locked, api_discount_percent, created_at
       FROM public.users WHERE uid=$1`, [uid]
    );
    if (userRes.rows.length === 0) return res.status(404).json({ success: false, msg: 'User not found' });

    const [txnStatsRes, recentTxRes, countsRes, invitedRes, referredByRes] = await Promise.all([
      pool.query(`SELECT status, COUNT(*)::int AS count FROM public.transactions WHERE uid=$1 GROUP BY status`, [uid]),
      pool.query(`SELECT id, request_id, type, status, amount, amount_charged, discount, product, created_at
                  FROM public.transactions WHERE uid=$1 ORDER BY created_at DESC LIMIT 10`, [uid]),
      Promise.all([
        pool.query(`SELECT COUNT(*)::int AS n FROM public.user_api_keys WHERE uid=$1`, [uid]),
        pool.query(`SELECT COUNT(*)::int AS n FROM public.user_webhooks WHERE uid=$1`, [uid]),
        pool.query(`SELECT COUNT(*)::int AS n FROM public.virtual_accounts WHERE uid=$1`, [uid])
      ]),
      pool.query(`SELECT COUNT(*)::int AS invited FROM public.referrals WHERE referrer_uid=$1`, [uid]),
      pool.query(`SELECT COUNT(*)::int AS referred_by FROM public.referrals WHERE referred_uid=$1`, [uid])
    ]);

    const txnStats = txnStatsRes.rows.reduce((acc, r) => (acc[r.status] = r.count, acc), {});
    const counts = {
      apiKeys: countsRes[0].rows[0].n,
      webhooks: countsRes[1].rows[0].n,
      virtualAccounts: countsRes[2].rows[0].n,
      referrals: { invited: invitedRes.rows[0].invited, referredBy: referredByRes.rows[0].referred_by }
    };

    res.json({
      success: true,
      user: userRes.rows[0],
      txnStats,
      recentTransactions: recentTxRes.rows,
      counts
    });
  } catch (e) {
    console.error('User detail error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch user' });
  }
});

// PATCH /api/admin/users/:uid — update allowed fields
router.patch('/:uid', requireAdmin, async (req, res) => {
  const uid = req.params.uid;
  const allowed = ['full_name', 'phone', 'is_admin', 'is_verified', 'is_locked', 'phone_locked', 'api_discount_percent'];
  const set = [];
  const params = [];
  try {
    for (const k of allowed) {
      if (req.body[k] !== undefined) {
        if (k === 'api_discount_percent') {
          const val = Number(req.body[k]);
          if (Number.isNaN(val) || val < 0 || val > 100) {
            return res.status(400).json({ success: false, msg: 'api_discount_percent must be between 0 and 100' });
          }
          params.push(val);
        } else if (typeof req.body[k] === 'boolean') {
          params.push(req.body[k]);
        } else {
          params.push(req.body[k]);
        }
        set.push(`${k} = $${params.length}`);
      }
    }
    if (set.length === 0) return res.status(400).json({ success: false, msg: 'No valid fields' });

    params.push(uid);
    const sql = `UPDATE public.users SET ${set.join(', ')} WHERE uid=$${params.length} RETURNING uid, full_name, email, phone, balance, is_admin, is_verified, is_locked, phone_locked, api_discount_percent, created_at`;
    const out = await pool.query(sql, params);
    res.json({ success: true, user: out.rows[0] });
  } catch (e) {
    console.error('Update user error:', e);
    res.status(500).json({ success: false, msg: 'Failed to update user' });
  }
});

// POST /api/admin/users/:uid/adjust-balance
router.post('/:uid/adjust-balance', requireAdmin, async (req, res) => {
  const uid = req.params.uid;
  const { direction, amount, reason } = req.body || {};
  const amt = Number(amount);
  if (!['credit','debit'].includes(direction)) return res.status(400).json({ success: false, msg: 'direction must be credit or debit' });
  if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ success: false, msg: 'amount must be a positive number' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const balRes = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [uid]);
    if (balRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'User not found' });
    }
    const before = parseFloat(balRes.rows[0].balance);
    const delta = direction === 'credit' ? amt : -amt;

    const updRes = await client.query('UPDATE public.users SET balance = balance + $1 WHERE uid=$2 RETURNING balance', [delta, uid]);
    const after = parseFloat(updRes.rows[0].balance);

    const request_id = `ADM-ADJ-${Date.now()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;
    const reference = `ADMIN-${direction.toUpperCase()}`;

    await client.query(
      `INSERT INTO public.transactions
       (request_id, uid, type, status, amount, amount_charged, discount, balance_before, balance_after, product, message, provider, reference)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        request_id,
        uid,
        'ADJUSTMENT',
        'SUCCESS',
        Math.abs(amt),
        0, // amount_charged (no provider charge)
        0, // discount
        before,
        after,
        'admin-adjust',
        `${direction} ${amt} | ${reason || 'no reason provided'}`,
        'admin',
        reference
      ]
    );

    await client.query('COMMIT');
    res.json({ success: true, before, after, request_id });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Adjust balance error:', e);
    res.status(500).json({ success: false, msg: 'Failed to adjust balance' });
  } finally {
    client.release();
  }
});

// POST /api/admin/users/:uid/reset-password — create reset token
router.post('/:uid/reset-password', requireAdmin, async (req, res) => {
  const uid = req.params.uid;
  const token = crypto.randomBytes(20).toString('hex');
  const expiry = Date.now() + 15 * 60 * 1000; // 15 minutes
  try {
    const r = await pool.query('UPDATE public.users SET reset_token=$1, reset_expiry=$2 WHERE uid=$3 RETURNING email', [token, expiry, uid]);
    if (r.rows.length === 0) return res.status(404).json({ success: false, msg: 'User not found' });
    res.json({ success: true, token, expiresAt: expiry, email: r.rows[0].email });
  } catch (e) {
    console.error('Reset token error:', e);
    res.status(500).json({ success: false, msg: 'Failed to create reset token' });
  }
});

// Related lists
router.get('/:uid/api-keys', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id, name, last4, prefix, scopes, active, created_at, last_used_at
       FROM public.user_api_keys WHERE uid=$1 ORDER BY created_at DESC`, [req.params.uid]
    );
    res.json({ success: true, data: r.rows });
  } catch (e) {
    console.error('API keys list error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch API keys' });
  }
});
router.get('/:uid/webhooks', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id, url, events, version, active, created_at, last_delivery_at
       FROM public.user_webhooks WHERE uid=$1 ORDER BY created_at DESC`, [req.params.uid]
    );
    res.json({ success: true, data: r.rows });
  } catch (e) {
    console.error('Webhooks list error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch webhooks' });
  }
});
router.get('/:uid/virtual-accounts', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id, bank_name, account_name, account_number, account_reference, created_at
       FROM public.virtual_accounts WHERE uid=$1 ORDER BY created_at DESC`, [req.params.uid]
    );
    res.json({ success: true, data: r.rows });
  } catch (e) {
    console.error('VA list error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch virtual accounts' });
  }
});
router.get('/:uid/transactions', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id, request_id, type, status, amount, amount_charged, product, created_at
       FROM public.transactions WHERE uid=$1 ORDER BY created_at DESC LIMIT 50`, [req.params.uid]
    );
    res.json({ success: true, data: r.rows });
  } catch (e) {
    console.error('User transactions error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch user transactions' });
  }
});

module.exports = router;
