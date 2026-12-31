
// server/transactions.admin.js — Admin Transactions API
// KEEP ALL original endpoints + Auto-Verify for VTU 3 / 2FAST
'use strict';

const express = require('express');

const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

// ==================== IMPORTS ====================
let updateStatus = null;
let refundFn = null;
let fireWebhook = async () => {};

try {
  const createOrder = require('../API/controllers/_createOrder');
  updateStatus = createOrder.updateStatus;
  refundFn = createOrder.refund;
  console.log('✅ [Admin] Webhook/order helpers loaded');
} catch (e) {
  console.warn('⚠️ [Admin] _createOrder not available:', e.message);
}

try {
  const webhooks = require('../API/utils/webhooks');
  fireWebhook = async (uid, event, payload) => {
    try {
      const { rows } = await pool.query(
        `SELECT webhook_events FROM users WHERE uid = $1`,
        [uid]
      );
      if (!rows[0]) return;

      const enabledEvents = rows[0].webhook_events;
      if (Array.isArray(enabledEvents) && enabledEvents.length > 0) {
        if (!enabledEvents.includes(event)) return;
      }

      if (typeof webhooks.queue === 'function') {
        await webhooks.queue(uid, event, payload);
      } else if (typeof webhooks.deliver === 'function') {
        await webhooks.deliver(uid, event, payload);
      }
    } catch (err) {
      console.error(`[Webhook Error] uid=${uid}, event=${event}:`, err.message);
    }
  };
  console.log('✅ [Admin] Webhook delivery loaded');
} catch (e) {
  console.warn('⚠️ [Admin] Webhook delivery not available:', e.message);
}

// ==================== LEDGER HELPERS ====================
let txTableColsCache = null;

async function getTransactionsColumns(client) {
  if (txTableColsCache) return txTableColsCache;
  const { rows } = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name='transactions'"
  );
  txTableColsCache = rows.map(r => r.column_name);
  return txTableColsCache;
}

async function insertLedgerLocal(client, {
  uid, category, amount_charged, balance_before, balance_after,
  request_id, direction = 'debit', status = 'processing-api'
}) {
  try {
    const cols = await getTransactionsColumns(client);
    const type = `${category}_api_${direction}`;
    const fields = ['uid', 'type', 'status', 'amount', 'fee', 'balance_before', 'balance_after'];
    const values = [
      uid, type, status,
      Math.abs(Number(amount_charged)),
      0, balance_before, balance_after
    ];
    if (cols.includes('request_id')) { fields.push('request_id'); values.push(request_id); }
    if (cols.includes('transaction_ref')) { fields.push('transaction_ref'); values.push(request_id); }
    if (cols.includes('created_at')) { fields.push('created_at'); values.push(new Date()); }
    const placeholders = values.map((_, i) => '$' + (i + 1)).join(',');
    await client.query(
      `INSERT INTO transactions (${fields.join(',')}) VALUES (${placeholders})`,
      values
    );
  } catch (e) {
    console.warn('[insertLedger] Error:', e.message);
  }
}

// Parse NUMERIC as float, BIGINT as int
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));

// ==================== MIDDLEWARE ====================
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

function isPendingStatus(s) {
  const x = String(s || '').toLowerCase();
  return (
    x.includes('pend') ||
    x.includes('process') ||
    x.includes('hold') ||
    x.includes('queued') ||
    x.includes('initiated')
  );
}

function safeNum(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const mapProviderToLocal = (providerStatus = '') => {
  const s = String(providerStatus).toLowerCase();
  if (s === 'completed-api' || s === 'success' || s === 'completed' || s === 'successful') return 'SUCCESS';
  if (s === 'refunded' || s === 'refunded-api') return 'REFUNDED';
  if (s === 'failed' || s === 'failed-api' || s === 'cancelled' || s === 'canceled') return 'FAILED';
  if (['processing-api', 'queued-api', 'initiated-api', 'on-hold', 'pending'].includes(s)) return 'PENDING';
  return 'PENDING';
};

const map2FastStatus = (status = '') => {
  const s = String(status).toLowerCase();
  if (s === 'successful' || s === 'success' || s === 'completed') return 'SUCCESS';
  if (s === 'failed' || s === 'error' || s === 'refunded' || s === 'cancelled') return 'FAILED';
  return 'PENDING';
};

function isVtu3Provider(provider) {
  const p = String(provider || '').toUpperCase();
  return p.includes('VTU 3') || p.includes('2FAST') || p.includes('AMAKSUB');
}

function isVtu1Provider(provider) {
  const p = String(provider || '').toUpperCase();
  return p.includes('VTU 1') || p === 'VTU1';
}

/**
 * Extract correct reference for provider lookup.
 * - API users: often have extra.provider_request_id
 * - Normal users: usually request_id or reference
 */
function getProviderReference(tx) {
  let extra = {};
  try {
    extra = typeof tx.extra === 'string' ? JSON.parse(tx.extra) : (tx.extra || {});
  } catch (_) {
    extra = {};
  }

  if (extra.provider_request_id) return String(extra.provider_request_id);
  if (extra.providerRequestId) return String(extra.providerRequestId);
  if (tx.reference && String(tx.reference).length > 3) return String(tx.reference);
  return String(tx.request_id);
}

/**
 * SAFE REFUND
 * Only refund if user was actually debited.
 * amount = balance_before - balance_after (preferred)
 * fallback = amount_charged
 */
async function executeSafeRefund(client, t, adminEmail, reasonText) {
  const uid = t.uid;
  const reqId = t.request_id;
  const balBefore = safeNum(t.balance_before);
  const balAfter = safeNum(t.balance_after);
  const charged = safeNum(t.amount_charged) ?? safeNum(t.amount) ?? 0;

  let actualDebit = 0;
  if (balBefore != null && balAfter != null && balBefore > balAfter) {
    actualDebit = Number((balBefore - balAfter).toFixed(2));
  } else if (charged > 0) {
    // Only use charged if balances are missing; still safer than blind refund
    actualDebit = Number(charged.toFixed(2));
  }

  if (!Number.isFinite(actualDebit) || actualDebit <= 0) {
    return {
      refunded: false,
      amount: 0,
      newBalance: null,
      msg: 'User was not debited. No refund issued.'
    };
  }

  // Lock user + credit once
  const userRes = await client.query(
    `UPDATE public.users
     SET balance = balance + $1
     WHERE uid::text = $2
     RETURNING balance`,
    [actualDebit, String(uid)]
  );

  if (!userRes.rows[0]) {
    return {
      refunded: false,
      amount: 0,
      newBalance: null,
      msg: 'User not found. Refund skipped.'
    };
  }

  const newBalance = Number(userRes.rows[0].balance);

  // Mark api_transactions if present (prevents later double refund)
  try {
    await client.query(
      `UPDATE public.api_transactions
       SET status = 'refunded-api',
           meta_data = COALESCE(meta_data, '{}'::jsonb) || $1::jsonb,
           updated_at = NOW()
       WHERE request_id = $2 AND uid::text = $3
         AND status IS DISTINCT FROM 'refunded-api'`,
      [
        JSON.stringify({
          admin_rejected: true,
          rejected_by: adminEmail,
          reason: reasonText,
          refunded_amount: actualDebit,
          at: new Date().toISOString()
        }),
        reqId,
        String(uid)
      ]
    );
  } catch (_) {
    // api_transactions may not exist for normal-user txs
  }

  // Ledger credit entry
  await insertLedgerLocal(client, {
    uid: String(uid),
    category: t.type || 'admin',
    amount_charged: actualDebit,
    balance_before: safeNum(t.user_balance) ?? (newBalance - actualDebit),
    balance_after: newBalance,
    request_id: reqId,
    direction: 'credit',
    status: 'refunded-api'
  });

  return {
    refunded: true,
    amount: actualDebit,
    newBalance,
    msg: `Refunded ₦${actualDebit}`
  };
}

// ==================== CORE MANUAL ACTION ====================
async function handleManualAction(req, res, transactionId) {
  const id = parseInt(transactionId, 10);
  const { action, reason } = req.body || {};
  const normalized = String(action || '').toLowerCase();

  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, msg: 'Invalid transaction id' });
  }

  if (!['fail', 'failed', 'success', 'complete', 'completed'].includes(normalized)) {
    return res.status(400).json({
      success: false,
      msg: 'Invalid action. Use: fail, failed, success, complete, or completed'
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const txRes = await client.query(
      `SELECT t.*, u.balance AS user_balance
       FROM public.transactions t
       JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.id = $1
       FOR UPDATE OF t, u`,
      [id]
    );

    if (txRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    const t = txRes.rows[0];
    if(['withdrawal','deposit','smm_order'].includes(t.type)||/_api_(debit|credit)$|^bulk_/.test(t.type)||['airtime','data','tv','electricity','betting','epin','exampin'].includes(t.type)&&['VTU 1','VTU 2','VTU 3','vtu','vmVtu 2'].includes(t.provider)|| (await client.query("SELECT 1 FROM cafe_ops.dispatch_checks WHERE origin='web' AND source_id=$1",[String(t.id)])).rowCount){await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Managed by Transaction Centre. Use the central history check.'});}
    const currentStatus = String(t.status || '');

    if (!isPendingStatus(currentStatus)) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        msg: `Transaction is not pending. Current status: ${currentStatus}`
      });
    }

    let apiTx = null;
    try {
      const apiTxCheck = await client.query(
        `SELECT id, status, amount_charged, category
         FROM public.api_transactions
         WHERE request_id = $1 AND uid::text = $2
         FOR UPDATE`,
        [t.request_id, String(t.uid)]
      );
      apiTx = apiTxCheck.rows[0] || null;
    } catch (_) {}

    if (apiTx && apiTx.status === 'refunded-api') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        msg: 'Transaction is already refunded in api_transactions. Cannot modify.'
      });
    }

    const adminEmail = String(req.session?.admin?.email || 'admin');
    const reasonText = String(reason || 'Manually updated by admin');
    const nowISO = new Date().toISOString();

    // ========== APPROVE ==========
    if (['success', 'complete', 'completed'].includes(normalized)) {
      const adminNote = `[ADMIN] Approved by ${adminEmail} at ${nowISO} - ${reasonText}`;
      const newMessage = t.message ? `${t.message} | ${adminNote}` : adminNote;

      await client.query(
        `UPDATE public.transactions
         SET status = $1,
             provider_status = COALESCE(provider_status, $2),
             message = $3,
             extra = COALESCE(extra, '{}'::jsonb) || $4::jsonb
         WHERE id = $5`,
        [
          'SUCCESS',
          'completed-admin',
          newMessage,
          JSON.stringify({
            admin_manual: {
              action: 'SUCCESS',
              by: adminEmail,
              reason: reasonText,
              at: nowISO
            }
          }),
          id
        ]
      );

      if (apiTx) {
        await client.query(
          `UPDATE public.api_transactions
           SET status = 'completed-api',
               meta_data = COALESCE(meta_data, '{}'::jsonb) || $1::jsonb,
               updated_at = NOW()
           WHERE id = $2`,
          [
            JSON.stringify({
              admin_approved: true,
              approved_by: adminEmail,
              approved_at: nowISO,
              reason: reasonText
            }),
            apiTx.id
          ]
        );
      }

      await client.query('COMMIT');

      let webhookFired = false;
      try {
        await fireWebhook(t.uid, 'transaction.status_changed', {
          order_id: apiTx?.id || id,
          request_id: t.request_id,
          status: 'completed-api',
          admin_approved: true,
          approved_by: adminEmail,
          reason: reasonText,
          timestamp: nowISO
        });
        webhookFired = true;
      } catch (_) {}

      return res.json({
        success: true,
        action: 'SUCCESS',
        refunded: false,
        webhook_fired: webhookFired,
        msg: 'Transaction approved' + (webhookFired ? ' and webhook sent' : '')
      });
    }

    // ========== REJECT / FAIL ==========
    const refundData = await executeSafeRefund(client, t, adminEmail, reasonText);
    const refundNote = refundData.refunded ? ` (Refunded ₦${refundData.amount})` : '';
    const adminNote = `[ADMIN] Rejected by ${adminEmail} at ${nowISO} - ${reasonText}${refundNote}`;
    const newMessage = t.message ? `${t.message} | ${adminNote}` : adminNote;

    await client.query(
      `UPDATE public.transactions
       SET status = $1,
           provider_status = COALESCE(provider_status, $2),
           amount_charged = 0,
           message = $3,
           extra = COALESCE(extra, '{}'::jsonb) || $4::jsonb
       WHERE id = $5`,
      [
        'FAILED',
        'failed-admin',
        newMessage,
        JSON.stringify({
          admin_manual: {
            action: 'FAILED',
            by: adminEmail,
            reason: reasonText,
            at: nowISO,
            refunded: refundData.refunded,
            refund_amount: refundData.amount
          }
        }),
        id
      ]
    );

    await client.query('COMMIT');

    let webhookFired = false;
    try {
      await fireWebhook(t.uid, 'transaction.status_changed', {
        order_id: apiTx?.id || id,
        request_id: t.request_id,
        status: 'refunded-api',
        refund_reason: 'admin_rejected',
        refunded_amount: refundData.amount,
        balance_after_refund: refundData.newBalance,
        admin_rejected: true,
        rejected_by: adminEmail,
        reason: reasonText,
        timestamp: nowISO
      });
      webhookFired = true;
    } catch (_) {}

    return res.json({
      success: true,
      action: 'FAILED',
      refunded: refundData.refunded,
      refund_amount: refundData.amount,
      new_balance: refundData.newBalance,
      webhook_fired: webhookFired,
      msg: refundData.refunded
        ? `Transaction rejected, user refunded ₦${refundData.amount}` + (webhookFired ? ', webhook sent' : '')
        : 'Transaction rejected (no refund needed)' + (webhookFired ? ' and webhook sent' : '')
    });

  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[Admin Manual] Error:', e);
    return res.status(500).json({ success: false, msg: 'Server error: ' + e.message });
  } finally {
    client.release();
  }
}

// ==================== ROUTES ====================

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
  const {
    q, status, type, uid, service_id, request_id,
    phone, email, date_from, date_to, provider
  } = req.query;

  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, [
    'created_at', 'status', 'type', 'amount', 'amount_charged',
    'discount', 'request_id', 'uid', 'phone', 'provider'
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

  if (status)     { params.push(status);     conds.push(`t.status = $${params.length}`); }
  if (type)       { params.push(type);       conds.push(`t.type = $${params.length}`); }
  if (uid)        { params.push(uid);        conds.push(`t.uid::text = $${params.length}`); }
  if (service_id) { params.push(service_id); conds.push(`t.service_id = $${params.length}`); }
  if (request_id) { params.push(request_id); conds.push(`t.request_id = $${params.length}`); }
  if (phone)      { params.push(phone);      conds.push(`t.phone = $${params.length}`); }
  if (email)      { params.push(email);      conds.push(`u.email = $${params.length}`); }
  if (provider)   { params.push(provider);   conds.push(`t.provider = $${params.length}`); }
  if (date_from)  { params.push(date_from);  conds.push(`t.created_at >= $${params.length}::date`); }
  if (date_to)    { params.push(date_to);    conds.push(`t.created_at < $${params.length}::date + interval '1 day'`); }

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
      pool.query(dataSql, [...params, pageSize, offset])
    ]);

    res.json({
      success: true,
      data: dataRes.rows,
      page,
      pageSize,
      total: totalRes.rows[0].count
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
      'created_at', 'amount', 'amount_charged', 'uid', 'service_id', 'provider'
    ]);

    const conds = [
      `(LOWER(COALESCE(t.status, '')) LIKE '%pend%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%process%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%hold%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%queue%' OR
        LOWER(COALESCE(t.status, '')) LIKE '%initiat%')`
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
      pool.query(dataSql, [...params, pageSize, offset])
    ]);

    res.json({
      success: true,
      data: dataRes.rows,
      page,
      pageSize,
      total: totalRes.rows[0].count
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
      `SELECT t.*,
              COALESCE(u.email, '') AS email,
              COALESCE(u.full_name, '') AS full_name
       FROM public.transactions t
       LEFT JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.id = $1`,
      [id]
    );

    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    const request_id = tx.rows[0].request_id;

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT * FROM public.api_transactions WHERE request_id = $1 LIMIT 1`,
        [request_id]
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1`,
        [request_id]
      );
    } catch (_) {}

    res.json({
      success: true,
      tx: tx.rows[0],
      api: api.rows[0] || null,
      epins_count: epins.rows[0]?.count || 0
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
      `SELECT t.*,
              COALESCE(u.email, '') AS email,
              COALESCE(u.full_name, '') AS full_name
       FROM public.transactions t
       LEFT JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.request_id = $1`,
      [request_id]
    );

    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT * FROM public.api_transactions WHERE request_id = $1 LIMIT 1`,
        [request_id]
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1`,
        [request_id]
      );
    } catch (_) {}

    res.json({
      success: true,
      tx: tx.rows[0],
      api: api.rows[0] || null,
      epins_count: epins.rows[0]?.count || 0
    });
  } catch (e) {
    console.error('[Admin Detail by Request] Error:', e);
    res.status(500).json({ success: false, msg: 'Failed to fetch transaction' });
  }
});

// POST /api/admin/transactions/id/:id/manual
router.post('/id/:id/manual', requireAdmin, (req, res) => {
  return handleManualAction(req, res, req.params.id);
});

// POST /api/admin/transactions/by-request/:request_id/manual
router.post('/by-request/:request_id/manual', requireAdmin, async (req, res) => {
  const { request_id } = req.params;
  if (!request_id) {
    return res.status(400).json({ success: false, msg: 'request_id required' });
  }

  try {
    const r = await pool.query(
      `SELECT id FROM public.transactions WHERE request_id = $1 LIMIT 1`,
      [request_id]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }
    return handleManualAction(req, res, r.rows[0].id);
  } catch (e) {
    console.error('[Admin by-request manual] Error:', e);
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ================================================================
// All delayed decisions belong to the central worker, never the admin page.
const intake=require('./dispatch/intake');
router.post('/:request_id/auto-verify',requireAdmin,intake.admin);
router.post('/bulk-auto-verify',requireAdmin,intake.bulk);
router.post('/:request_id/requery',requireAdmin,intake.admin);
module.exports=router;
