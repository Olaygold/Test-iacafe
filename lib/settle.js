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
// Only call after locking a still-open original debit, in the same transaction.
async function returnDebit(c, t, amount) {
  const cents = Math.round(Number(amount) * 100);
  if (
    !Number.isSafeInteger(cents) ||
    cents <= 0 ||
    t.balance_before == null ||
    t.balance_after == null ||
    Math.round(Number(t.balance_before) * 100) - Math.round(Number(t.balance_after) * 100) !== cents
  )
    throw Error('Check original debit');
  const result = await c.query(
    'update users set balance=balance+$1 where uid=$2 returning balance-$1 as previous,balance',
    [amount, t.uid],
  );
  if (result.rowCount !== 1 || result.rows[0].balance == null) throw Error('Wallet unavailable');
  const ref = 'RF-' + crypto.randomUUID();
  await c.query(
    `insert into transactions(uid,request_id,transaction_ref,type,status,amount,balance_before,balance_after,message) values($1,$2,$2,'wallet_refund','success',$3,$4,$5,$6)`,
    [t.uid, ref, amount, result.rows[0].previous, result.rows[0].balance, 'Return for transaction #' + t.id],
  );
}
async function settle(pool, { uid, request_id, order_id, provider }, status, message, extra, after) {
  if (!['success', 'refunded'].includes(status) || (!request_id && !order_id)) throw Error('Invalid outcome');
  return atomic(pool, async (c) => {
    const { rows } = await c.query(
      `SELECT id,uid,provider,amount_charged,status,transaction_ref,balance_before,balance_after FROM transactions WHERE type='airtime'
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
    if (status === 'refunded') await returnDebit(c, t, t.amount_charged);
    await c.query(
      `UPDATE transactions SET status=$1,message=$2,extra=coalesce(extra::jsonb,'{}'::jsonb)||$3::jsonb WHERE id=$4`,
      [status, message, JSON.stringify(extra), t.id],
    );
    if (after) await after(c);
    else if (t.transaction_ref)
      await c.query(
        `update cafe_ops.air_watch set state=$2,checked=now(),note='trusted_relay' where channel='web' and reference=$1 and uid=$3 and request=$4 and state in ('pending','review')`,
        [t.transaction_ref, status, t.uid, request_id],
      );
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
module.exports = { atomic, settle, register, returnDebit };
