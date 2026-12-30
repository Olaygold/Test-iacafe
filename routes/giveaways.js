'use strict';
const path = require('node:path');

// Register once, after authentication/session middleware and before fallback routes.
module.exports = function registerGiveaways(app, { pool, requireAuth, publicDir, sendPageWithLoader }) {
  app.get('/giveaways', requireAuth, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    return sendPageWithLoader(res, path.join(publicDir, 'giveaways.html'));
  });

  app.get('/api/giveaways/mine', requireAuth, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const uid = req.session?.user?.uid;
    if (uid == null || !String(uid).trim()) return res.status(401).json({ success: false });
    try {
      // Never use a user ID from the URL. Do not send participant data or prize JSON.
      const { rows } = await pool.query(`
        SELECT code, slots, created_at,
               CASE WHEN closed THEN 'Closed' WHEN ends <= CURRENT_TIMESTAMP THEN 'Expired'
                    ELSE 'Open' END AS status
        FROM cafe_ops.gifts
        WHERE uid = $1
        ORDER BY created_at DESC NULLS LAST, code
        LIMIT 20`, [String(uid)]);
      return res.json({ success: true, data: rows });
    } catch (error) {
      console.error('[giveaways:mine]', error.code || 'history unavailable');
      return res.status(503).json({ success: false, message: 'Giveaway history is unavailable.' });
    }
  });
};
