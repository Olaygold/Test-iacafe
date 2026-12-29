// file: server/spin-chance.admin.js
const express = require('express');
const { pool } = require('../db');

const router = express.Router();

function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}
router.use(requireAdmin);

const toInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

// GET /api/admin/spin/search?q=...
// Search by uid, email, or phone (partial match)
router.get('/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ success: true, items: [] });

    const like = `%${q}%`;
    const sql = `
      SELECT uid, full_name, email, phone, COALESCE(spin_chances,0)::int AS spin_chances
      FROM users
      WHERE uid ILIKE $1 OR email ILIKE $1 OR phone ILIKE $1
      LIMIT 50
    `;
    const { rows } = await pool.query(sql, [like]);
    res.json({ success: true, items: rows || [] });
  } catch (err) {
    console.error('spin search error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// GET /api/admin/spin/user/:uid
router.get('/user/:uid', async (req, res) => {
  try {
    const uid = (req.params.uid || '').trim();
    if (!uid) return res.status(400).json({ success: false, msg: 'uid required' });

    const { rows } = await pool.query(
      `SELECT uid, full_name, email, phone, COALESCE(spin_chances,0)::int AS spin_chances
       FROM users WHERE uid=$1 LIMIT 1`,
      [uid]
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: 'User not found' });
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    console.error('spin get user error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/admin/spin/update
// Body:
//   - { uid, delta, reason? } to increment/decrement (delta can be negative)
//   - OR { uid, setTo, reason? } to set exact value
router.post('/update', async (req, res) => {
  const c = await pool.connect();
  try {
    const { uid, delta, setTo } = req.body || {};
    if (!uid) return res.status(400).json({ success: false, msg: 'uid is required' });

    await c.query('BEGIN');

    const u = await c.query(
      'SELECT COALESCE(spin_chances,0)::int AS spin_chances FROM users WHERE uid=$1 FOR UPDATE',
      [uid]
    );
    if (!u.rows.length) {
      await c.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'User not found' });
    }

    const oldSpin = toInt(u.rows[0].spin_chances);
    let newSpin;

    if (setTo !== undefined && setTo !== null && setTo !== '') {
      const val = Math.max(0, toInt(setTo));
      newSpin = val;
    } else if (delta !== undefined && delta !== null && delta !== '') {
      const d = toInt(delta);
      newSpin = Math.max(0, oldSpin + d);
    } else {
      await c.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Provide delta or setTo' });
    }

    // Optional: clamp to a max if needed (e.g., 1000)
    if (newSpin > 100000) newSpin = 100000; // just a safety cap

    await c.query('UPDATE users SET spin_chances=$1 WHERE uid=$2', [newSpin, uid]);
    await c.query('COMMIT');

    return res.json({ success: true, uid, old: oldSpin, now: newSpin });
  } catch (err) {
    try { await c.query('ROLLBACK'); } catch {}
    console.error('spin update error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    c.release();
  }
});

module.exports = router;
