'use strict';
const crypto = require('node:crypto');
async function atomic(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
async function settle(pool, { uid, request_id, order_id, provider }, status, message, extra) {
  if (!['success', 'refunded'].includes(status) || (!request_id && !order_id))
    throw Error('Invalid outcome');
  return atomic(pool, async (c) => {
    const { rows } = await c.query(
      `SELECT id,uid,provider,amount_charged,status FROM transactions WHERE type='airtime'
 AND ($1::text IS NULL OR request_id::text=$1) AND ($2::text IS NULL OR order_id::text=$2) FOR UPDATE`,
      [request_id, order_id],
    );
    const t = rows[0];
    if (
      rows.length !== 1 ||
      (uid != null && String(uid) !== String(t.uid)) ||
      (provider && t.provider !== provider)
    )
      return null;
    if (!['pending', 'processing'].includes(t.status)) return null;
    if (!(Number(t.amount_charged) > 0 && Number.isFinite(Number(t.amount_charged))))
      throw Error('Invalid charge');
    if (status === 'refunded') {
      const result = await c.query('UPDATE users SET balance=balance+$1 WHERE uid=$2', [
        t.amount_charged,
        t.uid,
      ]);
      if (result.rowCount !== 1) throw Error('Wallet not found');
    }
    await c.query('UPDATE transactions SET status=$1,message=$2,extra=$3 WHERE id=$4', [
      status,
      message,
      JSON.stringify(extra),
      t.id,
    ]);
    return t;
  });
}
// Only for a trusted relay implementing this contract. Do not infer provider signatures.
function register(router, pool, refer) {
  router.post('/webhook', async (req, res) => {
    if (!require('./relay')(req, process.env.AIRTIME_RELAY_SECRET)) return res.sendStatus(401);
    const { status, request_id, provider } = req.body;
    if (
      !['VTU 2', 'VTU 3'].includes(provider) ||
      typeof request_id !== 'string' ||
      !request_id ||
      !['success', 'refunded', 'failed'].includes(status)
    )
      return res.sendStatus(422);
    try {
      const t = await settle(
        pool,
        { request_id, provider },
        status === 'success' ? status : 'refunded',
        'Confirmed by payment relay',
        { status, provider, request_id },
      );
      if (t && status === 'success')
        await refer(t.uid, t.amount_charged, request_id).catch(() =>
          console.error('Referral requires reconciliation'),
        );
      res.json({ ok: true, applied: Boolean(t) });
    } catch {
      res.sendStatus(503);
    }
  });
}
module.exports = { atomic, settle, register };
