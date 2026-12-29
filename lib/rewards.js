const { atomic } = require('./settle');
const rates = require('./rates');
// Only a committed purchase may advance a referral. One reference can count once.
exports.record = (pool, uid, requestId) =>
  atomic(pool, async (c) => {
    if (!requestId) return false;
    const tx = (
      await c.query(
        `SELECT coalesce(amount_charged,amount) AS spend FROM transactions WHERE uid=$1 AND request_id=$2 AND lower(status) IN ('success','completed') FOR SHARE`,
        [uid, requestId],
      )
    ).rows;
    if (tx.length !== 1 || !(Number(tx[0].spend) > 0)) return false;
    const ref = (
      await c.query(
        `SELECT id FROM referrals WHERE referred_uid=$1 AND status='pending' AND expires_at>now() FOR UPDATE`,
        [uid],
      )
    ).rows;
    if (ref.length !== 1) return false;
    if (
      !(
        await c.query(
          'INSERT INTO cafe_ops.referral_events(uid,request_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [uid, requestId],
        )
      ).rowCount
    )
      return false;
    const updated = (
      await c.query(
        `UPDATE referrals SET transaction_count=transaction_count+1,total_spent=total_spent+$1 WHERE id=$2 RETURNING transaction_count,total_spent`,
        [tx[0].spend, ref[0].id],
      )
    ).rows[0];
    if (updated.transaction_count >= 10 && Number(updated.total_spent) >= 1000) {
      const value = await rates.get(c, 'incentives.web.referral');
      await c.query('INSERT INTO cafe_ops.reward_quotes(referral_id,amount) VALUES($1,$2)', [
        ref[0].id,
        value,
      ]);
      await c.query("UPDATE referrals SET status='qualified',qualified_at=now() WHERE id=$1", [
        ref[0].id,
      ]);
    }
    return true;
  });
exports.credit = (pool) =>
  atomic(pool, async (c) => {
    const { rows } = await c.query(
      `SELECT r.id, r.referrer_uid,q.amount FROM referrals r LEFT JOIN cafe_ops.reward_quotes q ON q.referral_id=r.id::text WHERE r.status='qualified' AND r.qualified_at<=now()-interval '3 days' ORDER BY r.id FOR UPDATE OF r SKIP LOCKED`,
    );
    for (const r of rows) {
      // Existing qualified referrals must be matched to their historical terms before a rate edit.
      if (r.amount == null) throw Error('Historical referral amount requires reconciliation');
      await c.query(
        `INSERT INTO referral_ledger(uid,amount,type,referral_id) SELECT $1,$2,'credit',$3 WHERE NOT EXISTS(SELECT 1 FROM referral_ledger WHERE referral_id=$3 AND type='credit')`,
        [r.referrer_uid, r.amount, r.id],
      );
      await c.query("UPDATE referrals SET status='credited',credited_at=now() WHERE id=$1", [r.id]);
    }
    return rows.length;
  });
// Combined predicate and update re-check eligibility after waiting for competing writers.
exports.expire = async (pool) =>
  (
    await pool.query(
      "UPDATE referrals SET status='disqualified',disqualified_at=now() WHERE status='pending' AND expires_at<=now()",
    )
  ).rowCount;
