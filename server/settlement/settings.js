'use strict';
// Read once BEFORE loading purchase handlers. Hot-swapping a running process would leave
// legacy timers alive and could change ownership between a debit and provider response.
const name = 'settings:verification';
let savedAtBoot = false;
const environment = () => ['observe', 'pilot'].includes(process.env.IA_SETTLEMENT);
async function boot(pool) {
  if (environment()) return require('./finance').boot(pool, false);
  // This patch is for a migrated backend. A failed read must not silently start old refund workers.
  const { rows } = await pool.query('select enabled from ia_settle.controls where name=$1', [name]);
  savedAtBoot = rows[0]?.enabled === true;
  await require('./finance').boot(pool, savedAtBoot);
  if (savedAtBoot) await require('./worker').init(pool);
}
function state(rows) {
  if (environment()) return 'server';
  if (savedAtBoot) return 'running';
  return rows.some((r) => r.name === name && r.enabled) ? 'restart' : 'off';
}
// Serialize owner changes, including provider toggles and the bulk pause action.
async function lock(c) {
  await c.query('select pg_advisory_xact_lock(2751866, 50401)');
}
async function configure(c, action, check, audit, actor) {
  await lock(c);
  const routes = Object.values(require('./providers').registry)
    .filter((r) => r.parse || r.native)
    .map((r) => r.id);
  if (action === 'enable') {
    check(!environment() && !savedAtBoot, 'Verification already configured. Refresh the page.');
    await require('./worker').init(c);
    const pending = await c.query(
      `select 1 from ia_settle.jobs where bound is not null and state not in ('complete','refunded') limit 1`,
    );
    check(!pending.rowCount, 'Reconcile open managed purchases before changing worker ownership.');
    const added = await c.query(
      `insert into ia_settle.controls as ctl(name,enabled) values($1,true)
      on conflict(name) do update set enabled=true where not ctl.enabled`,
      [name],
    );
    check(added.rowCount === 1, 'Setting already saved. Refresh the page.');
  } else {
    check(
      action === 'pause' &&
        (savedAtBoot || process.env.IA_SETTLEMENT === 'observe') &&
        process.env.IA_SETTLEMENT !== 'pilot',
      'Action unavailable. Refresh the page.',
    );
  }
  const paused = await c.query(
    `update ia_settle.controls set enabled=false where enabled and name=any($1::text[]) returning name`,
    [routes],
  );
  await require('./finance').revoke(c, null, audit, actor);
  await audit(
    c,
    null,
    action === 'enable' ? 'verification_saved' : 'workers_paused',
    { paused: paused.rows.map((r) => r.name) },
    actor,
  );
  return { success: true, restart: action === 'enable' };
}
module.exports = { boot, state, lock, configure, enabled: () => savedAtBoot };
