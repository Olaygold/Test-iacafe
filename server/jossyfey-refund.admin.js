// server/jossyfey-refund.admin.js — Admin manual refund for Jossyfey data purchases
require('dotenv').config();
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));



function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// POST /api/admin/jossyfey/refund/:request_id
router.post('/refund/:request_id', requireAdmin, async (req, res) => {
  const { request_id } = req.params;
  const reason = (req.body?.reason || 'Manual refund').slice(0, 250);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Get target transaction
    const txr = await client.query(`
      SELECT * FROM public.transactions WHERE request_id=$1 FOR UPDATE
    `, [request_id]);

    if (!txr.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'Transaction not found' });
    }

    const tx = txr.rows[0];
    if (tx.type !== 'DATA' || tx.provider !== 'JO') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Not a Jossyfey DATA transaction' });
    }

    // Already successful? No refund needed. Already refunded?
    const extra = tx.extra || {};
    if (String(tx.status).toUpperCase() === 'SUCCESS') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Transaction succeeded; cannot refund' });
    }
    if (extra && (extra.refunded === true || extra.manual_refund === true)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Already refunded' });
    }

    const amount = Number(tx.amount || 0);
    if (amount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Nothing to refund' });
    }

    // Credit user
    const ur = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [tx.uid]);
    if (!ur.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'User not found' });
    }
    const userBalBefore = Number(ur.rows[0].balance || 0);
    const userBalAfter = +(userBalBefore + amount).toFixed(2);

    await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [userBalAfter, tx.uid]);

    // Mark original transaction failed/refunded
    await client.query(`
      UPDATE public.transactions
   SET status = CASE
                   WHEN UPPER(status)='FAILED' THEN status
                   ELSE 'FAILED'
                END,
       message = CONCAT(COALESCE(message,''), ' • REFUNDED: ', $2::text),
       extra = COALESCE(extra,'{}'::jsonb) || $3::jsonb,
       updated_at = now()
 WHERE id = $1
    `, [tx.id, reason, JSON.stringify({ manual_refund: true, refund_reason: reason, refunded_at: new Date().toISOString() })]);

    // Insert REFUND ledger row
    const refundReqId = `RF-${tx.request_id}`;
    await client.query(`
      INSERT INTO public.transactions
        (request_id, uid, type, status,
         amount, amount_charged, discount,
         balance_before, balance_after,
         phone, product, service_id, customer_id,
         message, provider, extra, created_at)
      VALUES
        ($1, $2, 'REFUND', 'SUCCESS',
         $3, 0, 0,
         $4, $5,
         $6, $7, $8, $6,
         $9, 'SYSTEM', $10, now())
    `, [
      refundReqId, tx.uid,
      amount,
      userBalBefore, userBalAfter,
      tx.phone,
      `REFUND for ${tx.product} (${tx.request_id})`,
      tx.service_id,
      `Manual refund: ${reason}`,
      JSON.stringify({ original_request_id: tx.request_id, provider: tx.provider })
    ]);

    await client.query('COMMIT');
    res.json({ success: true, msg: 'Refund completed', refund_request_id: refundReqId });
  } catch (err) {
    console.error('Admin refund error:', err);
    try { await client.query('ROLLBACK'); } catch {}
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

module.exports = router;
