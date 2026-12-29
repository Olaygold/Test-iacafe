// routes/airtime-cash.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');

// CONFIG (env or default)
const NETS = Object.fromEntries(
  ['MTN', 'GLO', 'AIRTEL', '9MOBILE'].map((network) => {
    const recipient = (process.env[`AIRCASH_${network}_RECIPIENT`] || '').trim();
    const active =
      process.env[`AIRCASH_${network}_ACTIVE`] === 'true' && /^0[789]\d{9}$/.test(recipient);
    return [network, { active, recipient: active ? recipient : '' }];
  }),
);

const MATCH_WINDOW_MIN = Number(process.env.AIRCASH_MATCH_WINDOW_MIN || 120); // 2 hours

function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

function normalizePhone(input) {
  if (!input) return null;
  const d = String(input).replace(/\D/g, '');
  if (d.startsWith('234') && d.length >= 13) return '0' + d.slice(3, 13);
  if (d.length >= 11) return d.slice(-11);
  if (d.length === 10) return '0' + d;
  return d || null;
}

function netCfg(network) {
  const key = network?.toUpperCase();
  return NETS[key] || null;
}

const logChange = require('../server/operations').writeLog;
const { atomic } = require('../lib/settle');
router.get('/meta', auth, async (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production' && process.env.CHECKOUT_ENABLED !== 'true')
      return res.json({ success: true, active: [], discounts: {}, recipients: {} });
    const active = Object.keys(NETS).filter((k) => NETS[k].active && NETS[k].recipient);
    const discounts = {},
      recipients = {};
    for (const k of active) {
      discounts[k] =
        (await require('../lib/rates').get(pool, 'manual-conversion.web.' + k.toLowerCase())) / 100;
      recipients[k] = NETS[k].recipient;
    }
    res.set('Cache-Control', 'no-store').json({ success: true, active, discounts, recipients });
  } catch {
    return require('../lib/unavailable')(req, res);
  }
});
// USER: Create airtime sale request
// POST /api/airtime-cash/create { network, amount, sender_phone }
router.post('/create', auth, async (req, res) => {
  try {
    const { network, amount, sender_phone } = req.body || {};
    const uid = req.session.user.uid;

    if (!network) return res.status(400).json({ success: false, msg: 'Select network' });
    const cfg = netCfg(network);
    if (!cfg || !cfg.active || !cfg.recipient)
      return res
        .status(400)
        .json({ success: false, msg: `${network} is not active for airtime-to-cash` });

    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < 50)
      return res.status(400).json({ success: false, msg: 'Minimum amount is ₦50' });

    const sender = normalizePhone(sender_phone);
    if (!sender || sender.length !== 11)
      return res.status(400).json({ success: false, msg: 'Enter a valid sender phone (11 digits)' });

    const discount =
      (await require('../lib/rates').get(pool, 'manual-conversion.web.' + network.toLowerCase())) / 100;
    if (req.body.quoted_rate != null && req.body.quoted_rate !== discount)
      return res.status(409).json({ success: false, msg: 'Rate changed. Please reload.' });
    const payout = Math.max(0, +(amt * (1 - discount)).toFixed(2));
    const requestId = `AIRCASH_${uid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    await pool.query(
      `INSERT INTO airtime_sales
       (request_id, uid, network, expected_amount, discount_percent, payout_amount,
        expected_sender, recipient_number, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'awaiting_transfer',NOW(),NOW())`,
      [requestId, uid, network.toUpperCase(), amt, discount, payout, sender, cfg.recipient],
    );

    res.json({
      success: true,
      request_id: requestId,
      network: network.toUpperCase(),
      expected_amount: amt,
      discount_percent: discount,
      payout_amount: payout,
      recipient_number: cfg.recipient,
      msg: "Create successful. Send airtime to the recipient number, then tap 'I have sent'.",
    });
  } catch (e) {
    console.error('aircash create:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// USER: I have sent
// POST /api/airtime-cash/i-sent { request_id }
router.post('/i-sent', auth, async (req, res) => {
  try {
    const { request_id } = req.body || {};
    const uid = req.session.user.uid;
    if (!request_id) return res.status(400).json({ success: false, msg: 'request_id required' });

    const { rows } = await pool.query(
      `UPDATE airtime_sales
       SET status = CASE WHEN status='awaiting_transfer' THEN 'user_sent' ELSE status END,
           user_sent_at = CASE WHEN status='awaiting_transfer' THEN NOW() ELSE user_sent_at END,
           updated_at = NOW()
       WHERE request_id=$1 AND uid=$2
       RETURNING request_id, status, network, expected_amount, payout_amount, recipient_number, expected_sender`,
      [request_id, uid],
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: 'Sale not found' });

    res.json({
      success: true,
      sale: rows[0],
      msg: 'Marked as sent. We’ll verify automatically via SMS.',
    });
  } catch (e) {
    console.error('aircash i-sent:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// USER: Status
// GET /api/airtime-cash/status?request_id=...
router.get('/status', auth, async (req, res) => {
  try {
    const { request_id } = req.query || {};
    const uid = req.session.user.uid;
    if (!request_id) return res.status(400).json({ success: false, msg: 'request_id required' });

    const { rows } = await pool.query(
      `SELECT request_id, network, expected_amount, payout_amount, expected_sender,
              recipient_number, status, message, created_at, updated_at, completed_at
       FROM airtime_sales WHERE request_id=$1 AND uid=$2`,
      [request_id, uid],
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: 'Not found' });
    res.json({ success: true, sale: rows[0] });
  } catch (e) {
    console.error('aircash status:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ================= ADMIN APIs ================= */

function adminAuth(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// List sales
// GET /api/admin/airtime-cash?s=awaiting_transfer|user_sent|completed|rejected&q=phone|request_id
router.get('/admin', adminAuth, async (req, res) => {
  try {
    const { s, q, page = 1, pageSize = 50 } = req.query || {};
    const vals = [];
    let where = 'WHERE 1=1';
    if (s) {
      vals.push(s);
      where += ` AND status=$${vals.length}`;
    }
    if (q) {
      vals.push(`%${q}%`);
      where += ` AND (request_id ILIKE $${vals.length} OR expected_sender ILIKE $${vals.length} OR uid ILIKE $${vals.length})`;
    }
    const limit = Math.min(Number(pageSize) || 50, 200);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const { rows } = await pool.query(
      `SELECT id, request_id, uid, network, expected_amount, payout_amount, discount_percent,
              expected_sender, recipient_number, status, message, matched_sms_id, created_at, updated_at, completed_at
       FROM airtime_sales
       ${where}
       ORDER BY created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      vals,
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    console.error('aircash admin list:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// List unmatched SMS inbox
// GET /api/admin/airtime-cash/sms?unmatched=1&q=
router.get('/admin/sms', adminAuth, async (req, res) => {
  try {
    const { unmatched, q, page = 1, pageSize = 50 } = req.query || {};
    const vals = [];
    let where = 'WHERE 1=1';
    if (unmatched === '1') where += ' AND matched=FALSE';
    if (q) {
      vals.push(`%${q}%`);
      where += ` AND (sender ILIKE $${vals.length} OR body ILIKE $${vals.length})`;
    }
    const limit = Math.min(Number(pageSize) || 50, 200);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const { rows } = await pool.query(
      `SELECT id, sender, body, sim, message_time, received_at, parsed_amount, network, matched
       FROM sms_inbox
       ${where}
       ORDER BY received_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      vals,
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    console.error('aircash admin sms:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// Admin: Approve (manual credit) if auto-match failed
// POST /api/admin/airtime-cash/approve { id }
router.post('/admin/approve', adminAuth, async (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ success: false, msg: 'id required' });

    const reason = req.body.reason;
    if (typeof reason !== 'string' || reason.trim().length < 6 || reason.length > 300)
      return res.status(400).json({ success: false, msg: 'Document verification before crediting.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const sale = (await client.query('SELECT * FROM airtime_sales WHERE id=$1 FOR UPDATE', [id]))
        .rows[0];
      if (
        !sale ||
        !['user_sent', 'awaiting_transfer', 'verifying'].includes(sale.status) ||
        !sale.matched_sms_id ||
        !(Number(sale.payout_amount) > 0)
      ) {
        await client.query('ROLLBACK');
        return res
          .status(409)
          .json({ success: false, msg: 'Requires an open sale with a linked receipt.' });
      }
      const receipt = await client.query(
        'SELECT id FROM sms_inbox WHERE id=$1 AND matched AND parsed_amount=$2 AND upper(network)=upper($3) FOR UPDATE',
        [sale.matched_sms_id, sale.expected_amount, sale.network],
      );
      if (
        !receipt.rowCount ||
        (
          await client.query(
            "SELECT 1 FROM airtime_sales WHERE matched_sms_id=$1 AND status='completed'",
            [sale.matched_sms_id],
          )
        ).rowCount
      ) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, msg: 'No matching unused receipt.' });
      }
      await logChange(
        client,
        req.session.admin.email,
        'aircash.credit',
        String(id),
        reason,
        { status: sale.status },
        { amount: sale.payout_amount, sms: sale.matched_sms_id },
      );
      // lock user row
      const u = await client.query(`SELECT balance FROM users WHERE uid=$1 FOR UPDATE`, [sale.uid]);
      if (!u.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'User not found' });
      }
      const before = Number(u.rows[0].balance || 0);
      const after = +(before + Number(sale.payout_amount)).toFixed(2);

      await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [after, sale.uid]);

      const fee = Math.max(0, Number(sale.expected_amount) - Number(sale.payout_amount));
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'airtime_cash','success',$3,$4,$5,$6,
                 $7,$8,$9,$10,NOW())`,
        [
          sale.request_id,
          sale.uid,
          sale.payout_amount,
          fee,
          before,
          after,
          `Airtime→Cash ${sale.network} ₦${Number(sale.expected_amount).toLocaleString()}`,
          sale.expected_sender,
          sale.matched_sms_id ? `SMS${sale.matched_sms_id}` : sale.request_id,
          'Manual approval',
        ],
      );

      await client.query(
        `UPDATE airtime_sales SET status='completed', message=$1, completed_at=NOW(), updated_at=NOW() WHERE id=$2`,
        ['Approved by admin', sale.id],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.json({ success: true, msg: 'Approved and credited' });
  } catch (e) {
    console.error('aircash admin approve:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// Admin: Reject sale
// POST /api/admin/airtime-cash/reject { id, reason }
router.post('/admin/reject', adminAuth, async (req, res) => {
  try {
    const { id, reason } = req.body || {};
    if (!id) return res.status(400).json({ success: false, msg: 'id required' });
    if (typeof reason !== 'string' || reason.trim().length < 6 || reason.length > 300)
      return res.status(400).json({ success: false, msg: 'Reason required' });
    const changed = await atomic(pool, async (c) => {
      const result = await c.query(
        "UPDATE airtime_sales SET status='rejected',message=$1,updated_at=now() WHERE id=$2 AND status IN ('user_sent','awaiting_transfer','verifying') AND matched_sms_id IS NULL",
        [reason, id],
      );
      if (!result.rowCount) return false;
      await logChange(c, req.session.admin.email, 'aircash.reject', String(id), reason, null, null);
      return true;
    });
    if (!changed) return res.status(409).json({ success: false, msg: 'Already resolved or linked' });
    res.json({ success: true, msg: 'Rejected' });
  } catch (e) {
    console.error('aircash admin reject:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// Admin: Manually link an SMS to a sale (optional)
// POST /api/admin/airtime-cash/link { sale_id, sms_id }
router.post('/admin/link', adminAuth, async (req, res) => {
  try {
    const { sale_id, sms_id } = req.body || {};
    if (!sale_id || !sms_id)
      return res.status(400).json({ success: false, msg: 'sale_id and sms_id required' });

    const linked = await atomic(pool, async (c) => {
      const sale = (
        await c.query(
          "SELECT network,expected_amount FROM airtime_sales WHERE id=$1 AND status IN ('user_sent','awaiting_transfer','verifying') AND matched_sms_id IS NULL FOR UPDATE",
          [sale_id],
        )
      ).rows[0];
      if (!sale) return false;
      const result = await c.query(
        'UPDATE sms_inbox SET matched=true WHERE id=$1 AND matched IS NOT TRUE AND parsed_amount=$2 AND upper(network)=upper($3)',
        [sms_id, sale.expected_amount, sale.network],
      );
      if (!result.rowCount) return false;
      await c.query('UPDATE airtime_sales SET matched_sms_id=$1,updated_at=now() WHERE id=$2', [
        sms_id,
        sale_id,
      ]);
      await logChange(
        c,
        req.session.admin.email,
        'aircash.link',
        String(sale_id),
        'Linked matching receipt',
        null,
        { sms_id },
      );
      return true;
    });
    if (!linked)
      return res
        .status(409)
        .json({ success: false, msg: 'Receipt or sale unavailable, or details do not match.' });
    res.json({ success: true, msg: 'Linked' });
  } catch (e) {
    console.error('aircash admin link:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
