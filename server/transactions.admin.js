
// server/transactions.admin.js — Admin Transactions API
// KEEP ALL original endpoints + Auto-Verify for VTU 3 / 2FAST
'use strict';

const express = require('express');
const axios = require('axios');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

// ==================== 2FAST / VTU 3 PROVIDER ====================
let provider2Fast = null;
try {
  provider2Fast = require('../API/utils/provider_amaksub');
  console.log('✅ [Admin] 2FAST provider loaded');
} catch (e) {
  console.warn('⚠️ [Admin] 2FAST provider not available:', e.message);
}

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
  if (req.staffGrant==='orders') return next();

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

    if(txRes.rowCount!==1 || (await client.query('select 1 from public.transactions where id=$1 limit 2',[txRes.rows[0].id])).rowCount!==1){
      await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Shared transaction ID. Review each request in Settlement.'});
    }
    const t = txRes.rows[0];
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
         WHERE id = $5 AND uid=$6 AND request_id=$7 AND type IS NOT DISTINCT FROM $8`,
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
          id,t.uid,t.request_id,t.type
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
       WHERE id = $5 AND uid=$6 AND request_id=$7 AND type IS NOT DISTINCT FROM $8`,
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
        id,t.uid,t.request_id,t.type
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

    if(tx.rows.length>1)return res.status(409).json({success:false,msg:'Ambiguous record. Inspect individual requests in Settlement.'});
    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    const request_id = tx.rows[0].request_id;

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT * FROM public.api_transactions WHERE request_id = $1 AND uid=$2 LIMIT 1`,
        [request_id,tx.rows[0].uid]
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1 AND uid=$2`,
        [request_id,tx.rows[0].uid]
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

    if(tx.rows.length>1)return res.status(409).json({success:false,msg:'Ambiguous record. Inspect individual requests in Settlement.'});
    if (tx.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    let api = { rows: [] };
    try {
      api = await pool.query(
        `SELECT * FROM public.api_transactions WHERE request_id = $1 AND uid=$2 LIMIT 1`,
        [request_id,tx.rows[0].uid]
      );
    } catch (_) {}

    let epins = { rows: [{ count: 0 }] };
    try {
      epins = await pool.query(
        `SELECT COUNT(*)::int AS count FROM public.epin_vouchers WHERE request_id = $1 AND uid=$2`,
        [request_id,tx.rows[0].uid]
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
      `SELECT id FROM public.transactions WHERE request_id = $1 LIMIT 2`,
      [request_id]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }
    if(r.rows.length!==1)return res.status(409).json({success:false,msg:'Ambiguous request.'});
    return handleManualAction(req, res, r.rows[0].id);
  } catch (e) {
    console.error('[Admin by-request manual] Error:', e);
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ================================================================
// NEW: AUTO-VERIFY single transaction (VTU 3 / 2FAST + VTU 1)
// POST /api/admin/transactions/:request_id/auto-verify
// ================================================================
router.post('/:request_id/auto-verify', requireAdmin, async (req, res) => {
  const { request_id } = req.params;
  const adminEmail = String(req.session?.admin?.email || 'admin');
  const nowISO = new Date().toISOString();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const txRes = await client.query(
      `SELECT t.*, u.balance AS user_balance
       FROM public.transactions t
       JOIN public.users u ON u.uid::text = t.uid::text
       WHERE t.request_id = $1
       FOR UPDATE OF t, u`,
      [request_id]
    );

    if (!txRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    if(txRes.rowCount!==1 || (await client.query('select 1 from public.transactions where id=$1 limit 2',[txRes.rows[0].id])).rowCount!==1){
      await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Shared transaction ID. Review each request in Settlement.'});
    }
    const t = txRes.rows[0];

    if (!isPendingStatus(t.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        msg: `Transaction already finalized (${t.status})`
      });
    }

    // Rate-limit: avoid hammering provider (optional but safer)
    let extra = {};
    try {
      extra = typeof t.extra === 'string' ? JSON.parse(t.extra) : (t.extra || {});
    } catch (_) {}
    const lastCheck = extra?.auto_verify?.at ? new Date(extra.auto_verify.at).getTime() : 0;
    if (lastCheck && Date.now() - lastCheck < 60 * 1000) {
      await client.query('ROLLBACK');
      return res.status(429).json({
        success: false,
        msg: 'Please wait at least 60 seconds between auto-verify attempts for this transaction'
      });
    }

    const providerRef = getProviderReference(t);
    let remoteStatus = 'PENDING';
    let remoteMessage = '';
    let rawResponse = null;

    if (isVtu3Provider(t.provider)) {
      if (!provider2Fast || typeof provider2Fast.verifyTransaction !== 'function') {
        await client.query('ROLLBACK');
        return res.status(503).json({ success: false, msg: '2FAST verify helper not configured' });
      }

      const vRes = await provider2Fast.verifyTransaction(providerRef);
      rawResponse = vRes;

      // 2FAST may return:
      // { status:'success', data:{ status:'Successful', ... } }
      // or { status:'error', message:'Transaction not found...' }
      if (String(vRes?.status).toLowerCase() === 'error') {
        remoteStatus = 'PENDING'; // not found yet => keep pending (safer)
        remoteMessage = vRes?.message || 'Not found at provider yet';
      } else {
        const data = vRes?.data || {};
        remoteStatus = map2FastStatus(data.status || vRes.status);
        remoteMessage = data.response || data.message || vRes.message || 'Verified via 2FAST';
      }

    } else if (isVtu1Provider(t.provider)) {
      const vRes = await axios.post(
        'https://vtu.ng/wp-json/api/v2/requery',
        { request_id: providerRef },
        {
          headers: {
            Authorization: `Bearer ${process.env.VTU_TOKEN}`,
            'Content-Type': 'application/json'
          },
          timeout: 15000
        }
      );
      rawResponse = vRes.data;
      const code = String(vRes.data?.code || '').toLowerCase();
      const msg = String(vRes.data?.message || '').toLowerCase();
      if (code === 'success' || msg.includes('success') || msg.includes('completed')) {
        remoteStatus = 'SUCCESS';
      } else if (code === 'failed' || msg.includes('fail') || msg.includes('refund')) {
        remoteStatus = 'FAILED';
      } else {
        remoteStatus = 'PENDING';
      }
      remoteMessage = vRes.data?.message || 'Verified via VTU 1';

    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        msg: `Auto-verify not supported for provider: ${t.provider || 'unknown'}`
      });
    }

    // ===== SUCCESS =====
    if (remoteStatus === 'SUCCESS') {
      const note = `[ADMIN] Auto-verified SUCCESS by ${adminEmail} at ${nowISO} - ${remoteMessage}`;
      const newMessage = t.message ? `${t.message} | ${note}` : note;

      await client.query(
        `UPDATE public.transactions
         SET status = 'SUCCESS',
             provider_status = COALESCE(provider_status, 'completed-api'),
             message = $1,
             last_requery_at = NOW(),
             requery_attempts = COALESCE(requery_attempts, 0) + 1,
             extra = COALESCE(extra, '{}'::jsonb) || $2::jsonb
         WHERE request_id = $3`,
        [
          newMessage,
          JSON.stringify({
            auto_verify: {
              result: 'SUCCESS',
              by: adminEmail,
              at: nowISO,
              provider_ref: providerRef,
              raw: rawResponse
            }
          }),
          request_id
        ]
      );

      try {
        await client.query(
          `UPDATE public.api_transactions
           SET status = 'completed-api', updated_at = NOW()
           WHERE request_id = $1`,
          [request_id]
        );
      } catch (_) {}

      await client.query('COMMIT');

      try {
        await fireWebhook(t.uid, 'transaction.status_changed', {
          request_id,
          status: 'completed-api',
          admin_auto_verified: true,
          verified_by: adminEmail,
          timestamp: nowISO
        });
      } catch (_) {}

      return res.json({
        success: true,
        action: 'SUCCESS',
        refunded: false,
        msg: 'Transaction verified as Successful',
        provider_ref: providerRef
      });
    }

    // ===== FAILED =====
    if (remoteStatus === 'FAILED') {
      const reason = `Provider reported failure: ${remoteMessage}`;
      const refundData = await executeSafeRefund(client, t, adminEmail, reason);

      const note = `[ADMIN] Auto-verified FAILED by ${adminEmail} at ${nowISO}. ${refundData.msg}. ${remoteMessage}`;
      const newMessage = t.message ? `${t.message} | ${note}` : note;

      await client.query(
        `UPDATE public.transactions
         SET status = 'FAILED',
             provider_status = COALESCE(provider_status, 'failed-api'),
             amount_charged = 0,
             message = $1,
             last_requery_at = NOW(),
             requery_attempts = COALESCE(requery_attempts, 0) + 1,
             extra = COALESCE(extra, '{}'::jsonb) || $2::jsonb
         WHERE request_id = $3`,
        [
          newMessage,
          JSON.stringify({
            auto_verify: {
              result: 'FAILED',
              by: adminEmail,
              at: nowISO,
              provider_ref: providerRef,
              refunded: refundData.refunded,
              refund_amount: refundData.amount,
              raw: rawResponse
            }
          }),
          request_id
        ]
      );

      await client.query('COMMIT');

      try {
        await fireWebhook(t.uid, 'transaction.status_changed', {
          request_id,
          status: 'refunded-api',
          refund_reason: 'provider_failed_auto_verify',
          refunded_amount: refundData.amount,
          balance_after_refund: refundData.newBalance,
          admin_auto_verified: true,
          verified_by: adminEmail,
          timestamp: nowISO
        });
      } catch (_) {}

      return res.json({
        success: true,
        action: 'FAILED',
        refunded: refundData.refunded,
        refund_amount: refundData.amount,
        new_balance: refundData.newBalance,
        msg: `Transaction verified as Failed. ${refundData.msg}`,
        provider_ref: providerRef
      });
    }

    // ===== STILL PENDING =====
    await client.query(
      `UPDATE public.transactions
       SET last_requery_at = NOW(),
           requery_attempts = COALESCE(requery_attempts, 0) + 1,
           extra = COALESCE(extra, '{}'::jsonb) || $1::jsonb
       WHERE request_id = $2`,
      [
        JSON.stringify({
          auto_verify: {
            result: 'PENDING',
            by: adminEmail,
            at: nowISO,
            provider_ref: providerRef,
            raw: rawResponse,
            message: remoteMessage
          }
        }),
        request_id
      ]
    );
    await client.query('COMMIT');

    return res.json({
      success: true,
      action: 'PENDING',
      refunded: false,
      msg: remoteMessage || 'Still pending at provider',
      provider_ref: providerRef
    });

  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[Admin Auto-Verify] Error:', e);
    return res.status(500).json({
      success: false,
      msg: e.message || 'Verification error'
    });
  } finally {
    client.release();
  }
});

// ================================================================
// NEW: BULK AUTO-VERIFY
// POST /api/admin/transactions/bulk-auto-verify
// ================================================================
router.post('/bulk-auto-verify', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.body?.limit || '20', 10), 50);

    const { rows } = await pool.query(
      `SELECT request_id, provider
       FROM public.transactions
       WHERE (
         LOWER(COALESCE(status,'')) LIKE '%pend%'
         OR LOWER(COALESCE(status,'')) LIKE '%process%'
         OR LOWER(COALESCE(status,'')) LIKE '%hold%'
         OR LOWER(COALESCE(status,'')) LIKE '%queue%'
       )
       AND (
         UPPER(COALESCE(provider,'')) LIKE '%VTU 3%'
         OR UPPER(COALESCE(provider,'')) LIKE '%2FAST%'
         OR UPPER(COALESCE(provider,'')) LIKE '%AMAKSUB%'
         OR UPPER(COALESCE(provider,'')) LIKE '%VTU 1%'
       )
       ORDER BY created_at ASC
       LIMIT $1`,
      [limit]
    );

    if (!rows.length) {
      return res.json({
        success: true,
        msg: 'No pending VTU 3 / VTU 1 transactions found',
        results: { total: 0, successful: 0, failed_and_refunded: 0, still_pending: 0, errors: 0 }
      });
    }

    let successful = 0;
    let failed = 0;
    let pending = 0;
    let errors = 0;
    const details = [];

    // Call our own auto-verify logic via internal HTTP using admin cookie
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const cookie = req.headers.cookie;

    for (const row of rows) {
      try {
        const r = await axios.post(
          `${baseUrl}/api/admin/transactions/${encodeURIComponent(row.request_id)}/auto-verify`,
          {},
          {
            headers: { Cookie: cookie || '', 'Content-Type': 'application/json' },
            timeout: 20000,
            validateStatus: () => true
          }
        );

        const action = r.data?.action;
        if (r.data?.success && action === 'SUCCESS') successful++;
        else if (r.data?.success && action === 'FAILED') failed++;
        else if (r.data?.success && action === 'PENDING') pending++;
        else errors++;

        details.push({
          request_id: row.request_id,
          provider: row.provider,
          ok: !!r.data?.success,
          action: action || null,
          msg: r.data?.msg || r.data?.message || null
        });
      } catch (e) {
        errors++;
        details.push({
          request_id: row.request_id,
          provider: row.provider,
          ok: false,
          action: null,
          msg: e.message
        });
      }
    }

    return res.json({
      success: true,
      msg: `Processed ${rows.length} transactions`,
      results: {
        total: rows.length,
        successful,
        failed_and_refunded: failed,
        still_pending: pending,
        errors
      },
      details
    });
  } catch (e) {
    console.error('[Bulk Auto-Verify] Error:', e);
    return res.status(500).json({ success: false, msg: 'Bulk process failed' });
  }
});

// ================================================================
// EXISTING: PROVIDER REQUERY (VTU classic endpoint kept)
// POST /api/admin/transactions/:request_id/requery
// ================================================================
router.post('/:request_id/requery', requireAdmin, async (req, res) => {
  const { request_id } = req.params;

  const client = await pool.connect();
  let currentRow;

  try {
    await client.query('BEGIN');

    const rowRes = await client.query(
      `SELECT id, status, provider, extra, requery_attempts
       FROM public.transactions
       WHERE request_id = $1
       FOR UPDATE`,
      [request_id]
    );

    if (rowRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    currentRow = rowRes.rows[0];

    await client.query(
      `UPDATE public.transactions SET requerying = true WHERE request_id = $1`,
      [request_id]
    );

    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    client.release();
    console.error('[Admin Requery] Lock error:', e);
    return res.status(500).json({ success: false, msg: 'Failed to start requery' });
  } finally {
    client.release();
  }

  // If this is VTU 3 / 2FAST, prefer auto-verify path
  if (isVtu3Provider(currentRow.provider)) {
    try {
      // Redirect logic to auto-verify by reusing same route internally is complex;
      // just tell admin to use auto-verify endpoint (or call provider here similarly)
      return res.status(200).json({
        success: false,
        msg: 'This provider is VTU 3/2FAST. Use /auto-verify instead of /requery',
        suggest: `/api/admin/transactions/${request_id}/auto-verify`
      });
    } catch (_) {}
  }

  // Call VTU provider (classic)
  let providerResp;
  try {
    console.log(`[Admin Requery] Calling VTU for ${request_id}...`);

    const vtuRes = await axios.post(
      'https://vtu.ng/wp-json/api/v2/requery',
      { request_id },
      {
        headers: {
          Authorization: `Bearer ${process.env.VTU_TOKEN}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );

    providerResp = vtuRes.data;
  } catch (e) {
    await pool.query(
      `UPDATE public.transactions
       SET requerying = false,
           last_requery_at = NOW(),
           requery_attempts = COALESCE(requery_attempts, 0) + 1
       WHERE request_id = $1`,
      [request_id]
    );

    console.error('[Admin Requery] Provider error:', e.response?.data || e.message);
    return res.status(502).json({
      success: false,
      msg: 'Provider error',
      provider: e.response?.data || null
    });
  }

  try {
    const data = providerResp?.data || {};
    const providerStatus = data.status || '';
    const localStatus = providerResp?.code === 'success' && providerStatus
      ? mapProviderToLocal(providerStatus)
      : currentRow.status;

    await pool.query(
      `UPDATE public.transactions
       SET status = $1,
           last_requery_at = NOW(),
           requery_attempts = COALESCE(requery_attempts, 0) + 1,
           requerying = false,
           message = COALESCE($2, message),
           order_id = COALESCE($3, order_id),
           product = COALESCE($4, product),
           amount = COALESCE($5, amount),
           amount_charged = COALESCE($6, amount_charged),
           extra = COALESCE(extra, '{}'::jsonb) || $7::jsonb
       WHERE request_id = $8`,
      [
        localStatus,
        providerResp?.message || null,
        data.order_id || null,
        data.product_name || null,
        data.amount != null ? Number(data.amount) : null,
        data.amount_charged != null ? Number(data.amount_charged) : null,
        JSON.stringify({ last_requery: providerResp }),
        request_id
      ]
    );

    const updated = await pool.query(
      `SELECT * FROM public.transactions WHERE request_id = $1`,
      [request_id]
    );

    return res.json({
      success: true,
      provider: providerResp,
      mapped_status: localStatus,
      tx: updated.rows[0] || null
    });
  } catch (e) {
    console.error('[Admin Requery] Update error:', e);
    return res.status(500).json({
      success: false,
      msg: 'Failed to update transaction',
      provider: providerResp || null
    });
  }
});

module.exports = router;
