 // routes/announcements.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');

function requireUser(req, res, next){
  if (!req.session?.user?.uid) return res.status(401).json({ success:false, msg:'Unauthorized' });
  next();
}

// Top active announcement for this user
router.get('/', requireUser, async (req, res) => {
  try {
    const uid = String(req.session.user.uid);
    const { rows } = await pool.query(
      `SELECT id, message, priority, starts_at, expires_at
       FROM announcements a
       WHERE a.active=TRUE
         AND NOW() >= a.starts_at
         AND (a.expires_at IS NULL OR a.expires_at > NOW())
         AND (
           a.audience='all'
           OR (a.target_uids IS NOT NULL AND $1::text = ANY(a.target_uids::text[]))
         )
         AND NOT EXISTS (
           SELECT 1 FROM announcement_dismissals d
           WHERE d.announcement_id=a.id AND d.uid::text=$1::text
         )
       ORDER BY a.priority DESC, a.starts_at DESC
       LIMIT 1`,
      [uid]
    );
    res.json(rows[0] || null);
  } catch (e) {
    console.error('Announcements fetch error:', e);
    res.status(500).json({ success:false, msg:'Server error' });
  }
});

// Dismiss for this user
router.post('/:id/dismiss', requireUser, async (req, res) => {
  const uid = String(req.session.user.uid);
  const id = +req.params.id;
  await pool.query(
    `INSERT INTO announcement_dismissals(announcement_id, uid)
     VALUES($1,$2)
     ON CONFLICT (announcement_id, uid) DO NOTHING`,
    [id, uid]
  );
  res.json({ success:true });
});

module.exports = router;
