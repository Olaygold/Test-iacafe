'use strict';
const { atomic } = require('./settle');
const fetch = require('node-fetch');
exports.callbackOrigin = (env = process.env) => {
  try {
    const value = env.CLUBKONNECT_CALLBACK_BASE?.trim() || env.PUBLIC_ORIGIN?.trim();
    const url = new URL(value);
    if (url.protocol === 'https:' && url.origin === value.replace(/\/$/, '')) return url.origin;
  } catch {}
  return null;
};
exports.ready = () => Boolean(process.env.CLUBKONNECT_USER_ID && process.env.CLUBKONNECT_API_KEY);
// The callback is only a wake-up signal. Never take settlement instructions from it.
exports.verify = async (pool, { uid, ref, order, inspect = false, actor }) => {
  if (!exports.ready()) throw Error('Provider unavailable');
  if (!ref && !order) return null;
  const { rows } = await pool.query(
    `SELECT id,uid,phone,product,type,fee,message,request_id,transaction_ref,amount,status,created_at FROM transactions WHERE type='data' AND left(request_id,3)='CK_' AND ($1::text IS NULL OR uid::text=$1) AND ($2::text IS NULL OR request_id=$2) AND ($3::text IS NULL OR transaction_ref=$3) LIMIT 2`,
    [uid, ref || null, order || null],
  );
  if (rows.length !== 1) return null;
  const tx = rows[0],
    result = { success: true, tx, provider: {}, status_mapped: tx.status, action: 'unchanged' };
  if (tx.status !== 'pending' && !inspect) return result;
  const params = new URLSearchParams({
    UserID: process.env.CLUBKONNECT_USER_ID,
    APIKey: process.env.CLUBKONNECT_API_KEY,
    RequestID: tx.request_id,
  });
  const response = await fetch('https://www.nellobytesystems.com/APIQueryV1.asp?' + params, {
    timeout: 15000,
    redirect: 'error',
  });
  if (!response.ok || response.status === 202) throw Error('No definitive response');
  const data = await response.json();
  const orderid = String(data.orderid || ''),
    requestid = String(data.requestid || ''),
    status = String(data.status || data.orderstatus || '').toUpperCase(),
    code = String(data.statuscode || '');
  const known = tx.transaction_ref && tx.transaction_ref !== tx.request_id;
  if (
    (requestid && requestid !== tx.request_id) ||
    (known && orderid !== tx.transaction_ref) ||
    (!known && requestid !== tx.request_id) ||
    !/^\d+$/.test(orderid) ||
    data.error ||
    (data.orderstatus && String(data.orderstatus).toUpperCase() !== status)
  )
    throw Error('Awaiting matching evidence');
  const state =
    code === '200' && status === 'ORDER_COMPLETED'
      ? 'success'
      : status === 'ORDER_CANCELLED' && code === '400'
        ? 'refunded'
        : 'pending';
  result.status_mapped = state;
  result.provider = {
    orderid,
    statuscode: /^\d+$/.test(code) ? code : '',
    status: /^[A-Z_]+$/.test(status) ? status : 'UNKNOWN',
  };
  if (inspect) return result;
  const settled = await atomic(pool, async (c) => {
    const claim = await c.query(
      `UPDATE transactions SET last_ck_check_at=now(),transaction_ref=$1,status=$2,message=$3 WHERE id=$4 AND status='pending' AND transaction_ref IS NOT DISTINCT FROM $5 RETURNING id,uid,amount,balance_before,balance_after`,
      [orderid, state, 'CK verification: ' + state, tx.id, tx.transaction_ref],
    );
    if (!claim.rowCount) {
      result.status_mapped = (
        await c.query('SELECT status FROM transactions WHERE id=$1', [tx.id])
      ).rows[0].status;
      return result;
    }
    if (state === 'refunded') {
      await require('./settle').returnDebit(c, claim.rows[0], claim.rows[0].amount);
    }
    if (actor)
      await require('../server/operations').writeLog(
        c,
        actor,
        'ck.verified',
        tx.request_id,
        'Verified directly with ClubKonnect',
        { status: tx.status },
        { status: state, orderid },
      );
    result.action = state === 'pending' ? 'awaiting provider' : state;
    result.tx.status = state;
    return result;
  });
  if (settled.action === 'success')
    await require('./rewards')
      .record(pool, tx.uid, tx.request_id)
      .catch(() => console.error('Referral reconciliation needed'));
  return settled;
};
