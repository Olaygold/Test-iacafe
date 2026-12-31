'use strict';
const { pool, one, D, J, S, drain } = require('./push-core');
let booted = false,
  running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    const s = await one(`UPDATE ${S} SET heartbeat=now() RETURNING inbox_since`);
    if (!s) return;
    await pool.query(
      `UPDATE ${J} SET state='unknown',reason='Interrupted; not resent' WHERE state='sending' AND started<now()-interval '5 minutes'`,
    );
    await pool.query(
      `UPDATE ${J} SET state='cancelled',reason='Missed send window' WHERE state='waiting' AND due<now()-interval '1 hour'`,
    );
    if (s.inbox_since) {
      try {
        await pool.query(
          `INSERT INTO ${J}(device,uid,origin) SELECT d.id,d.uid,'inbox:'||n.id::text FROM public.notifications n JOIN ${D} d ON d.uid=n.uid::text JOIN ${S} s ON s.singleton WHERE n.created_at>=greatest(s.inbox_since,d.created_at,now()-interval '10 minutes') AND s.inbox_since IS NOT NULL AND n.read_at IS NULL AND (n.expires_at IS NULL OR n.expires_at>now()) ON CONFLICT(device,origin) DO NOTHING`,
        );
        await pool.query(`UPDATE ${S} SET inbox_error=false WHERE inbox_error`);
      } catch {
        await pool.query(`UPDATE ${S} SET inbox_error=true`);
      }
    }
    await drain();
  } catch (e) {
    if (e.code !== '42P01') console.warn('[Push] Worker:', e.code || 'error');
  } finally {
    running = false;
  }
}
module.exports = {
  init() {
    if (booted) return;
    booted = true;
    tick();
    setInterval(tick, 30000).unref();
  },
  tick,
};
