'use strict';
// The exam module itself decrypts, checks quantity and locks the source debit.
const { one, pool, tx, C, L, N, log } = require('./core');
module.exports = async function restore() {
  const o = await one(
    pool,
    `WITH candidate AS (SELECT e.ref,e.uid,e.channel,e.client_ref FROM cafe_ops.exam_orders_v1 e CROSS JOIN ${C} c WHERE c.singleton AND c.verify AND c.settle AND 'exampin'=ANY(c.engine_services) AND e.channel=ANY(c.sources) AND e.state='review' AND e.reason='Storing cards' AND e.recovery IS NOT NULL AND e.created_at<now()-interval '2 minutes' AND NOT EXISTS(SELECT FROM ${L} l WHERE l.ref=e.ref AND l.event='auto_storage_check') ORDER BY e.created_at LIMIT 1 FOR UPDATE OF e SKIP LOCKED),marked AS (INSERT INTO ${L}(ref,event,detail) SELECT ref,'auto_storage_check','Encrypted delivery only' FROM candidate ON CONFLICT DO NOTHING RETURNING ref) SELECT candidate.* FROM candidate JOIN marked USING(ref)`,
  );
  if (!o) return;
  try {
    await require('../../routes/exampins').retryStorage(o.ref);
    await tx(async (c) => {
      await log(c, o.ref, 'storage_restored', 'Verified encrypted delivery');
      await c.query(
        `INSERT INTO ${N}(uid,channel,ref,state,body,payload) VALUES($1,$2,$3,'delivered','Your exam PIN delivery is available in secure history.',$4) ON CONFLICT DO NOTHING`,
        [
          o.uid,
          o.channel,
          o.ref,
          {
            request_id: o.channel === 'api' ? o.client_ref : o.ref,
            status: 'completed-api',
            category: 'exampin',
          },
        ],
      );
    });
  } catch {
    await log(pool, o.ref, 'storage_review', 'Check secure history before manual restoration');
  }
};
