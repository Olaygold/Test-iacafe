'use strict';
// Only an authenticated callback or the original checkout may invoke this.
// Every path locks the same order before credit. Conflicting finals are not overwritten.
const { tx, log } = require('./core');
const { open, state } = require('./states');
async function settle(ref, decision, owner = null, providerRef = null) {
  if (!ref || !['success', 'pending', 'failed'].includes(decision))
    return { success: false, message: 'No final evidence' };
  return tx(async (c) => {
    const rows = (
      await c.query(
        `SELECT id,uid,request_id,status,amount,fee,balance_before,balance_after FROM transactions WHERE type='withdrawal' AND (request_id=$1 OR transaction_ref=$1) AND ($2::text IS NULL OR uid=$2) ORDER BY id LIMIT 2 FOR UPDATE`,
        [String(ref), owner],
      )
    ).rows;
    if (rows.length !== 1) return { success: false, message: 'Unique withdrawal not found' };
    const t = rows[0],
      prior = state(t.status);
    if (!open(t.status)) {
      const same = prior === decision || (prior === 'refunded' && decision === 'failed');
      if (!same && decision !== 'pending')
        await log(c, 'withdrawal:' + t.id, 'review_flag', 'Conflicting withdrawal result');
      return {
        success: same,
        message: same ? 'Already processed' : 'Check withdrawal history',
        status: prior,
      };
    }
    if (decision === 'failed') {
      const pay = await c.query(
        `UPDATE users SET balance=balance+($1::numeric-$2::numeric) WHERE uid=$3 AND balance IS NOT NULL AND $1::numeric>$2::numeric AND $1::numeric-$2::numeric=$4::numeric+coalesce($5::numeric,0) AND $4::numeric>0 AND coalesce($5::numeric,0)>=0`,
        [t.balance_before, t.balance_after, t.uid, t.amount, t.fee],
      );
      if (pay.rowCount !== 1) throw Error('Withdrawal debit not verified');
    }
    const status = { failed: 'refunded', pending: 'processing', success: 'success' }[decision];
    await c.query(
      `UPDATE transactions SET status=$1,transaction_ref=coalesce($2,transaction_ref),message=$3 WHERE id=$4`,
      [
        status,
        providerRef,
        {
          failed: 'Transfer failed; wallet refunded',
          pending: 'Awaiting provider',
          success: 'Transfer completed',
        }[decision],
        t.id,
      ],
    );
    await log(c, 'withdrawal:' + t.id, 'transfer_' + status, 'Confirmed transfer update');
    return { success: true, message: 'Withdrawal ' + status, status };
  });
}
async function reserveDeposit(c, reference) {
  if (!reference) throw Error('Reference required');
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['deposit:' + reference]);
  return !(
    await c.query("SELECT 1 FROM transactions WHERE type='deposit' AND transaction_ref=$1 LIMIT 1", [
      reference,
    ])
  ).rowCount;
}
module.exports = { settle, reserveDeposit };
