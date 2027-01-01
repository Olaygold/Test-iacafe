'use strict';
// Existing service-specific reconciliation algorithms run under one cross-replica scheduler.
const { one, audit, active } = require('./store');
const tasks = {
  power: async () => {
    await require('../../routes/electricity').runRequeryWorker();
    await require('../../API/controllers/electricity').runApiRequeryWorker();
  },
  exo: async () => {
    if (!process.env.EXO_API_KEY || !process.env.EXO_API_URL) throw Error('not configured');
    await require('../../API/controllers/smm').runSmmSyncTick();
  },
};
async function run(pool, name, execute = tasks[name]) {
  if (!active() || !Object.hasOwn(tasks, name)) return;
  const c = await pool.connect();
  let locked = false,
    destroy = false;
  try {
    const ready = await one(
      c,
      'select enabled and due<=now() ready from ia_settle.controls where name=$1',
      [name],
    );
    if (!ready?.ready) return;
    locked = (await one(c, `select pg_try_advisory_lock(2751866,hashtext($1)) locked`, [name])).locked;
    if (!locked) return;
    const take = await one(
      c,
      `update ia_settle.controls set due=now()+interval '5 minutes',heartbeat=now(),last_result='running' where name=$1 and enabled and due<=now() returning name`,
      [name],
    );
    if (!take) return;
    await audit(c, null, 'batch_started', { name });
    let result = 'batch_returned';
    try {
      await execute();
    } catch {
      result = 'batch_error';
    }
    await c.query(`update ia_settle.controls set last_result=$2 where name=$1`, [name, result]);
    await audit(c, null, result, { name });
  } finally {
    if (locked)
      try {
        await c.query('select pg_advisory_unlock(2751866,hashtext($1))', [name]);
      } catch {
        destroy = true;
      }
    c.release(destroy);
  }
}
async function note(pool, source, uid, ref, action, info = {}) {
  if (!active()) return;
  const table = source === 'api' ? 'api_transactions' : 'transactions';
  const result = await pool.query(
    `select ${source === 'web' ? 'ia_settle_id' : 'id'} origin_id from public.${table} where uid=$1 and request_id=$2`,
    [uid, ref],
  );
  if (result.rowCount === 1) await audit(pool, { source, ...result.rows[0] }, action, info, 'service');
}
module.exports = { tasks, run, note };
