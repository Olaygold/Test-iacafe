// file: server/notify.cleanup.js
const { pool } = require('../db');
const cron = require('node-cron');

function parseIntSafe(v, def) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : def;
}

module.exports = function initNotifyCleanup(opts = {}) {
  const RETENTION_DAYS = parseIntSafe(process.env.NOTIFY_RETENTION_DAYS, parseIntSafe(opts.days, 7));
  const ANN_RET_DAYS  = parseIntSafe(process.env.ANNOUNCEMENT_RETENTION_DAYS, parseIntSafe(opts.annDays, 90));

  async function cleanup(reason = 'scheduled') {
    const started = new Date().toISOString();
    try {
      // notifications: delete anything older than RETENTION_DAYS by created_at
      const delNotif = await pool.query(
        `DELETE FROM notifications
         WHERE created_at < NOW() - make_interval(days => $1)`,
        [RETENTION_DAYS]
      );
      // announcements: delete only those that are expired AND older than ANN_RET_DAYS
      const delAnn = await pool.query(
        `DELETE FROM announcements
         WHERE COALESCE(expires_at, created_at) < NOW() - make_interval(days => $1)`,
        [ANN_RET_DAYS]
      );

      console.log(`[notify.cleanup] ${started} (${reason}) deleted: notifications=${delNotif.rowCount}, announcements=${delAnn.rowCount}`);
    } catch (e) {
      console.error('[notify.cleanup] error:', e.message);
    }
  }

  // Run once on startup (after a short delay)
  setTimeout(() => cleanup('startup'), 8_000);

  // Schedule daily at 03:00 Africa/Lagos
  try {
    cron.schedule('0 3 * * *', () => cleanup('cron'), { timezone: 'Africa/Lagos' });
    console.log(`[notify.cleanup] scheduled daily 03:00 Africa/Lagos | retention notifications=${RETENTION_DAYS}d, announcements=${ANN_RET_DAYS}d`);
  } catch (e) {
    console.warn('[notify.cleanup] cron scheduling failed, falling back to 24h interval:', e.message);
    setInterval(() => cleanup('interval'), 24 * 60 * 60 * 1000);
  }

  // Return manual trigger if you ever want to call it
  return { runNow: () => cleanup('manual') };
};
