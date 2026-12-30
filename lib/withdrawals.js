'use strict';
const { atomic } = require('./settle');
// A successful HTTP request is not proof the bank transfer settled.
exports.outcome = (http, data) => {
  const status = String(data?.data?.status || '')
    .toLowerCase()
    .trim();
  const ref = data?.data?.reference || data?.reference;
  const providerRef = typeof ref === 'string' && ref.trim() && ref.length <= 160 ? ref.trim() : null;
  const confirmed = http >= 200 && http < 300 && http !== 202 && providerRef;
  if (confirmed && data.status === true && ['success', 'completed'].includes(status))
    return { outcome: 'success', providerRef };
  if (confirmed && data.status === false && ['failed', 'rejected', 'declined'].includes(status))
    return { outcome: 'failed', providerRef };
  return { outcome: 'pending', providerRef };
};
// Called after a verified callback or explicit terminal provider response.
exports.settle = (pool, ...args) => atomic(pool, (c) => exports.apply(c, ...args));
exports.apply = async (c, ref, next, providerRef = null) => {
  if (!ref || !['success', 'failed', 'processing'].includes(next)) throw Error('Invalid settlement');
  const { rows } = await c.query(
    `SELECT id,uid,status,amount,fee,balance_before,balance_after FROM transactions WHERE type='withdrawal' AND (transaction_ref=$1 OR request_id=$1) FOR UPDATE`,
    [ref],
  );
  if (rows.length !== 1) throw Error('Withdrawal reference requires reconciliation');
  const tx = rows[0],
    status = String(tx.status).toLowerCase();
  if (status === 'refunded' && ['failed', 'processing'].includes(next)) return 'refunded';
  if (!['pending', 'processing'].includes(status)) {
    if (status === next || next === 'processing') return status;
    throw Error('Conflicting terminal states require reconciliation');
  }
  if (next === 'failed') {
    const refund = Math.round((Number(tx.amount) + Number(tx.fee)) * 100);
    if (!Number.isSafeInteger(refund) || refund <= 0) throw Error('Invalid refund');
    await require('./settle').returnDebit(c, tx, refund / 100);
    next = 'refunded';
  }
  const message = {
    success: 'Transfer completed',
    refunded: 'Transfer failed — refunded to wallet',
    processing: 'Awaiting bank confirmation',
  }[next];
  await c.query(
    'UPDATE transactions SET status=$1,message=$2,transaction_ref=COALESCE($3,transaction_ref) WHERE id=$4',
    [next, message, providerRef, tx.id],
  );
  return next;
};
