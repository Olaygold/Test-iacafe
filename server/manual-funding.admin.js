// file: server/manual-funding.admin.js
const express = require('express');
const crypto = require('crypto');
const { pool } = require('../db');

const router = express.Router();

function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}
router.use(requireAdmin);

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// POST /api/admin/manual-funding/credit
// Body: { uid, amount, ref?, channel?, sender_name?, date_sent?, user_phone?, note? }
router.post('/credit', async (req, res) => {
  try {
    const {
      uid,
      amount,
      ref,
      channel,
      sender_name,
      date_sent,
      user_phone,
      note
    } = req.body || {};

    const amt = +safeNum(amount).toFixed(2);
    if (!uid) return res.status(400).json({ success: false, msg: 'uid is required' });
    if (!amt || amt < 2000) return res.status(400).json({ success: false, msg: 'Minimum amount is ₦2,000' });

    if(typeof ref!=='string'||!ref.trim()||ref.length>160||typeof note!=='string'||note.trim().length<6||note.length>300||!/^\d{1,10}(\.\d{1,2})?$/.test(String(amount)))return res.status(400).json({success:false,msg:'A unique payment reference, valid amount and reason are required.'});
    const txRef=ref.trim();
    const c = await pool.connect();
    try {
      await c.query('BEGIN');

      if(!await require('../lib/deposits').reserve(c,txRef,amt,amt)){await c.query('ROLLBACK');return res.status(409).json({success:false,msg:'Already processed'});}
      // Lock user row
      const u = await c.query('SELECT balance FROM users WHERE uid=$1 FOR UPDATE', [uid]);
      if (!u.rows.length) {
        await c.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'User not found' });
      }

      const before = safeNum(u.rows[0].balance);
      const net = amt; // fee = 0, net = amount
      const fee = 0;
      const after = +(before + net).toFixed(2);

      await c.query('UPDATE users SET balance=$1 WHERE uid=$2', [after, uid]);

      const reqId = `MF_${uid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const parts = [
        'Manual funding (admin)',
        channel ? `via ${channel}` : null,
        sender_name ? `from ${sender_name}` : null,
        date_sent ? `date ${new Date(date_sent).toLocaleString()}` : null,
        user_phone ? `phone ${user_phone}` : null,
        note ? `note ${note}` : null
      ].filter(Boolean);
      const message = parts.join(' | ');

      // Insert deposit transaction (only transactions table)
      const ins = await c.query(
        `INSERT INTO transactions
           (request_id, uid, type, status, amount, fee, net_amount,
            balance_before, balance_after, transaction_ref, message, created_at)
         VALUES ($1,$2,'deposit','success',$3,$4,$5,$6,$7,$8,$9,NOW())
         RETURNING id`,
        [reqId, uid, amt, fee, net, before, after, txRef, message]
      );
      const txId = ins.rows[0].id;

      await require('./operations').writeLog(c,req.session.admin.email,'wallet.manual_funding',uid,note,{balance:before},{balance:after,request_id:reqId,reference:txRef});
      await c.query('COMMIT');

      return res.json({
        success: true,
        msg: 'Wallet credited',
        data: {
          uid,
          amount: amt,
          fee,
          net,
          balance_before: before,
          balance_after: after,
          transaction_ref: txRef,
          transaction_id: txId
        }
      });
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch {}
      console.error('manual funding credit error:', e);
      return res.status(500).json({ success: false, msg: 'DB error' });
    } finally {
      c.release();
    }
  } catch (err) {
    console.error('manual funding credit handler error:', err);
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// Optional: list recent manual fundings from transactions table only
// GET /api/admin/manual-funding/recent?limit=50
router.get('/recent', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const q = await pool.query(
      `SELECT id, uid, type, status, amount, fee, net_amount,
              balance_before, balance_after, transaction_ref, message, created_at
       FROM transactions
       WHERE type='deposit'
         AND (message ILIKE 'Manual funding%' OR transaction_ref ILIKE 'MANUAL-%' OR request_id ILIKE 'MF_%')
       ORDER BY id DESC
       LIMIT $1`,
      [limit]
    );
    res.json({ success: true, items: q.rows });
  } catch (err) {
    console.error('manual funding recent error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
