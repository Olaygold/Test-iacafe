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
        `UPDATE referrals SET transaction_count=coalesce(transaction_count,0)+1,total_spent=coalesce(total_spent,0)+$1 WHERE id=$2 RETURNING transaction_count,total_spent`,
        [tx[0].spend, ref[0].id],
      )
    ).rows[0];
    if (updated.transaction_count >= 10 && Number(updated.total_spent) >= 1000) {
      const value = await rates.get(c, 'incentives.web.referral');
      await c.query('INSERT INTO cafe_ops.reward_quotes(referral_id,amount) VALUES($1,$2)', [
        ref[0].id,
        value,
      ]);
      await c.query("UPDATE referrals SET status='qualified',qualified_at=now() WHERE id=$1", [ref[0].id]);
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
      if (r.amount == null) {
        console.warn('Historical referral requires reconciliation');
        continue;
      }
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

// Run on the registration transaction. Ordinary invitations do not require the campaign extension.
exports.attribute = async (client, uid, ref) => {
  if (!ref || ref === uid) return false;
  const created = await client.query(
    `INSERT INTO referrals(referrer_uid,referred_uid,status,expires_at,transaction_count,total_spent)
    SELECT uid,$2,'pending',now()+interval '30 days',0,0 FROM users
    WHERE uid=$1 AND is_dummy IS NOT TRUE AND is_locked IS NOT TRUE ON CONFLICT DO NOTHING`,
    [ref, uid],
  );
  if (!created.rowCount) return false;
  await client.query('update users set referred_by=$1 where uid=$2', [ref, uid]);
  const { rows } = await client.query(`select to_regclass('public.campaigns') as campaigns,
    to_regclass('public.campaign_participants') participants,to_regclass('public.campaign_referrals') links`);
  if (rows[0].campaigns && rows[0].participants && rows[0].links) {
    await client.query(
      `INSERT INTO campaign_referrals(campaign_id,referrer_uid,referred_uid)
      SELECT c.id,$1,$2 FROM campaigns c JOIN campaign_participants cp ON cp.campaign_id=c.id
      WHERE c.status='active' AND now() BETWEEN c.start_date AND c.end_date AND cp.uid=$1 AND cp.is_dummy IS NOT TRUE
      ORDER BY c.start_date DESC LIMIT 1 ON CONFLICT DO NOTHING`,
      [ref, uid],
    );
  }
  return true;
};
