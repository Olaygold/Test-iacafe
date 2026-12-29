const cron = require('node-cron');
const { pool } = require('../db');
const ck = require('../lib/ck');
module.exports = () =>
  cron.schedule('*/1 * * * *', async () => {
    if (!ck.ready()) return;
    try {
      const { rows } = await pool.query(
        `WITH due AS (SELECT id FROM transactions WHERE type='data' AND left(request_id,3)='CK_' AND status='pending' AND created_at<now()-interval '10 minutes' AND coalesce(last_ck_check_at,to_timestamp(0))<now()-interval '5 minutes' ORDER BY last_ck_check_at NULLS FIRST,created_at LIMIT 10 FOR UPDATE SKIP LOCKED) UPDATE transactions t SET last_ck_check_at=now() FROM due WHERE due.id=t.id RETURNING t.request_id`,
      );
      for (const row of rows)
        await ck
          .verify(pool, { ref: row.request_id })
          .catch(() => console.warn('CK confirmation deferred'));
    } catch {
      console.error('CK queue unavailable');
    }
  });
