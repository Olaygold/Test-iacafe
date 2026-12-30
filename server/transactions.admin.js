// server/transactions.admin.js — Admin Transactions API
// Read-only compatibility endpoints; mutations are in Operations.
'use strict';

const express = require('express');

const { pool } = require('../db');

const router = express.Router();

function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// ==================== HELPERS ====================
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

// GET /api/admin/transactions/summary
router.get('/summary', requireAdmin, async (_req, res) => {
  try {
    const sql = `
      SELECT
        COUNT(*)::int AS total_all,
        COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS total_today,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('week', now()))::int AS total_week,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS total_month,
        COALESCE(SUM(amount_charged::numeric),0) AS sum_all,
        COALESCE(SUM(amount_charged::numeric) FILTER (WHERE created_at >= CURRENT_DATE),0) AS sum_today,
        COALESCE(SUM(amount_charged::numeric) FILTER (WHERE created_at >= date_trunc('week', now())),0) AS sum_week,
        COALESCE(SUM(amount_charged::numeric) FILTER (WHERE created_at >= date_trunc('month', now())),0) AS sum_month
      FROM public.transactions
    `;
    const statusSql = `
      SELECT status, COUNT(*)::int AS count
      FROM public.transactions
      GROUP BY status
    `;

    const [a, b] = await Promise.all([pool.query(sql), pool.query(statusSql)]);
    const totals = a.rows[0];
    const byStatus = b.rows.reduce((acc, r) => {
      acc[r.status] = r.count;
      return acc;
    }, {});

    res.json({ success: true, totals, byStatus });
  } catch (e) {
    console.error('[Admin Summary] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch summary' });
  }
});

// GET /api/admin/transactions
router.get('/', requireAdmin, async (req, res) => {
  const { q, status, type, uid, service_id, request_id, phone, email, date_from, date_to, provider } =
    req.query;

  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, [
    'created_at',
    'status',
    'type',
    'amount',
    'amount_charged',
    'discount',
    'request_id',
    'uid',
    'phone',
    'provider',
  ]);

  const conds = [];
  const params = [];

  if (q) {
    params.push(`%${q}%`);
    conds.push(`(
      t.request_id ILIKE $${params.length} OR
      t.uid::text ILIKE $${params.length} OR
      COALESCE(t.phone, '') ILIKE $${params.length} OR
      COALESCE(t.customer_id, '') ILIKE $${params.length} OR
      COALESCE(t.reference, '') ILIKE $${params.length} OR
      COALESCE(t.order_id, '') ILIKE $${params.length} OR
      COALESCE(t.product, '') ILIKE $${params.length} OR
      COALESCE(u.email, '') ILIKE $${params.length} OR
      COALESCE(u.full_name, '') ILIKE $${params.length}
    )`);
  }

  if (status) {
    params.push(status);
    conds.push(`t.status = $${params.length}`);
  }
  if (type) {
    params.push(type);
    conds.push(`t.type = $${params.length}`);
  }
  if (uid) {
    params.push(uid);
    conds.push(`t.uid::text = $${params.length}`);
  }
  if (service_id) {
    params.push(service_id);
    conds.push(`t.service_id = $${params.length}`);
  }
  if (request_id) {
    params.push(request_id);
    conds.push(`t.request_id = $${params.length}`);
  }
  if (phone) {
    params.push(phone);
    conds.push(`t.phone = $${params.length}`);
  }
  if (email) {
    params.push(email);
    conds.push(`u.email = $${params.length}`);
  }
  if (provider) {
    params.push(provider);
    conds.push(`t.provider = $${params.length}`);
  }
  if (date_from) {
    params.push(date_from);
    conds.push(`t.created_at >= $${params.length}::date`);
  }
  if (date_to) {
    params.push(date_to);
    conds.push(`t.created_at < $${params.length}::date + interval '1 day'`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  const fields = `
    t.id, t.request_id, t.uid, t.type, t.status,
    t.amount, t.amount_charged, t.discount,
    t.balance_before, t.balance_after,
    t.phone, t.product, t.service_id,
    t.customer_id, t.reference, t.order_id, t.provider,
    t.created_at
  `;

  try {
    const totalSql = `
      SELECT COUNT(*)::int AS count
      FROM public.transactions t
      LEFT JOIN public.users u ON u.uid::text = t.uid::text
      ${where}
    `;

    const dataSql = `
      SELECT ${fields},
             COALESCE(u.email, '') AS email,
             COALESCE(u.full_name, '') AS full_name
      FROM public.transactions t
      LEFT JOIN public.users u ON u.uid::text = t.uid::text
      ${where}
      ORDER BY t.${column} ${dir}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const [totalRes, dataRes] = await Promise.all([
      pool.query(totalSql, params),
      pool.query(dataSql, [...params, pageSize, offset]),
    ]);

    res.json({
      success: true,
      data: dataRes.rows,
      page,
      pageSize,
      total: totalRes.rows[0].count,
    });
  } catch (e) {
    console.error('[Admin List] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch transactions' });
  }
});

// GET /api/admin/transactions/pending
router.get('/pending', requireAdmin, async (req, res) => {
  try {
    const { page, pageSize, offset } = paged(req.query);
    const { column, dir } = allowSort(req.query.sort, [
      'created_at',
      'amount',
      'amount_charged',
      'uid',
      'service_id',
      'provider',
    ]);

    const conds = [
      `(LOWER(COALESCE(t.status, '')) LIKE '%pend%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%process%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%hold%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%queue%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%initiat%')`,
    ];
    const params = [];

    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      conds.push(`(
        t.request_id ILIKE $${params.length} OR
        t.uid::text ILIKE $${params.length} OR
        COALESCE(t.phone, '') ILIKE $${params.length} OR
        COALESCE(t.customer_id, '') ILIKE $${params.length} OR
        COALESCE(u.email, '') ILIKE $${params.length} OR
        COALESCE(u.full_name, '') ILIKE $${params.length}
      )`);
    }
    if (req.query.provider) {
      params.push(req.query.provider);
      conds.push(`t.provider = $${params.length}`);
    }
    if (req.query.type) {
      params.push(req.query.type);
      conds.push(`t.type = $${params.length}`);
    }

    const where = `WHERE ${conds.join(' AND ')}`;

    const fields = `
      t.id, t.request_id, t.uid, t.type, t.status,
      t.amount, t.amount_charged, t.discount,
      t.balance_before, t.balance_after,
      t.phone, t.product, t.service_id, t.provider,
      t.customer_id, t.created_at,
      COALESCE(u.email, '') AS email,
      COALESCE(u.full_name, '') AS full_name
    `;

    const totalSql = `
      SELECT COUNT(*)::int AS count
      FROM public.transactions t
      LEFT JOIN public.users u ON u.uid::text = t.uid::text
      ${where}
    `;

    const dataSql = `
      SELECT ${fields}
      FROM public.transactions t
      LEFT JOIN public.users u ON u.uid::text = t.uid::text
      ${where}
      ORDER BY t.${column} ${dir}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const [totalRes, dataRes] = await Promise.all([
      pool.query(totalSql, params),
      pool.query(dataSql, [...params, pageSize, offset]),
    ]);

    res.json({
      success: true,
      data: dataRes.rows,
      page,
      pageSize,
      total: totalRes.rows[0].count,
    });
  } catch (e) {
    console.error('[Admin Pending] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch pending transactions' });
  }
});

// GET /api/admin/transactions/id/:id
router.get('/id/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, msg: 'Invalid id' });
  }

  try {
    const tx = await pool.query(
      `SELECT t.id,t.uid,t.request_id,t.type,t.provider,t.service_id,t.status,t.amount,t.amount_charged,t.balance_before,t.balance_after,t.created_at,
              COALESCE(u.email, '') AS email,
              COALESCE(u.full_name, '') AS full_name
       FROM public.transactions t
       LEFT JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.id = $1`,
      [id],
    );

    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    const request_id = tx.rows[0].request_id;

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT id,status,request_id,category,amount_charged FROM public.api_transactions WHERE request_id = $1 and uid=$2 LIMIT 1`,
        [request_id, tx.rows[0].uid],
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1 and uid=$2`,
        [request_id, tx.rows[0].uid],
      );
    } catch (_) {}

    res.json({
      success: true,
      tx: tx.rows[0],
      api: api.rows[0] || null,
      epins_count: epins.rows[0]?.count || 0,
    });
  } catch (e) {
    console.error('[Admin Detail] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch transaction details' });
  }
});

// GET /api/admin/transactions/by-request/:request_id
router.get('/by-request/:request_id', requireAdmin, async (req, res) => {
  const { request_id } = req.params;

  try {
    const tx = await pool.query(
      `SELECT t.id,t.uid,t.request_id,t.type,t.provider,t.service_id,t.status,t.amount,t.amount_charged,t.balance_before,t.balance_after,t.created_at,
              COALESCE(u.email, '') AS email,
              COALESCE(u.full_name, '') AS full_name
       FROM public.transactions t
       LEFT JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.request_id = $1`,
      [request_id],
    );

    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT id,status,request_id,category,amount_charged FROM public.api_transactions WHERE request_id = $1 and uid=$2 LIMIT 1`,
        [request_id, tx.rows[0].uid],
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1 and uid=$2`,
        [request_id, tx.rows[0].uid],
      );
    } catch (_) {}

    res.json({
      success: true,
      tx: tx.rows[0],
      api: api.rows[0] || null,
      epins_count: epins.rows[0]?.count || 0,
    });
  } catch (e) {
    console.error('[Admin Detail by Request] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch transaction' });
  }
});

router.post('*', requireAdmin, (_req, res) =>
  res.status(409).json({ msg: 'Use Operations → Transactions for provider history and evidence review.' }),
);
module.exports = router;
