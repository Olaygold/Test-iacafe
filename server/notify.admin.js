// file: server/notify.admin.js
const express = require('express');
const { pool } = require('../db');
const router = express.Router();

// Optional realtime hub (no-op if missing)
const hub = (() => {
  try {
    const h = require('../lib/notifyHub');
    if (typeof h.broadcast === 'function' && typeof h.sendToMany === 'function') return h;
  } catch {}
  return { broadcast: () => {}, sendToMany: () => {} };
})();

function ensureAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// Create tables if missing (safe)
async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      uid TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT DEFAULT '',
      type TEXT DEFAULT 'info',
      priority INT DEFAULT 0,
      expires_at TIMESTAMPTZ NULL,
      created_by TEXT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_uid ON notifications(uid);
    CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at);
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcements (
      id BIGSERIAL PRIMARY KEY,
      message TEXT NOT NULL,
      audience TEXT DEFAULT 'all',    -- 'all' | 'uids'
      target_uids TEXT[] NULL,        -- only if audience='uids'
      priority INT DEFAULT 0,
      starts_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ NULL,
      active BOOLEAN DEFAULT TRUE,
      created_by TEXT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active);
    CREATE INDEX IF NOT EXISTS idx_announcements_created_at ON announcements(created_at);
  `);
}
ensureTables().catch(e => console.error('[notify] ensureTables error:', e.message));

function computeExpiry({ expiresAt, duration } = {}) {
  if (expiresAt) {
    const d = new Date(expiresAt);
    if (!isNaN(d)) return d;
  }
  if (duration) {
    const { days = 0, hours = 0, minutes = 0 } = duration;
    const ms = days * 864e5 + hours * 36e5 + minutes * 6e4;
    if (ms > 0) return new Date(Date.now() + ms);
  }
  return null;
}

// Segments
async function segmentUIDs(segment, options = {}) {
  switch (segment) {
    case 'no_pin': {
      const { rows } = await pool.query(`SELECT uid::text AS uid FROM users WHERE pin IS NULL`);
      return rows.map(r => r.uid);
    }
    case 'low_balance': {
      const lt = Number(options.balanceLT ?? 100);
      const { rows } = await pool.query(`SELECT uid::text AS uid FROM users WHERE balance < $1`, [lt]);
      return rows.map(r => r.uid);
    }
    case 'inactive_30d': {
      const { rows } = await pool.query(`
        SELECT u.uid::text AS uid
        FROM users u
        WHERE NOT EXISTS (
          SELECT 1 FROM transactions t WHERE t.uid = u.uid AND t.created_at > NOW() - INTERVAL '30 days'
        )
      `);
      return rows.map(r => r.uid);
    }
    default:
      return [];
  }
}

/* ============== Admin User Search ================== */
// GET /api/admin/notify/search-users?q=...
router.get('/search-users', ensureAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ success: true, items: [] });
  try {
    const like = `%${q}%`;
    const { rows } = await pool.query(
      `SELECT uid::text AS uid, full_name, email, phone, balance, created_at
       FROM users
       WHERE uid::text ILIKE $1 OR email ILIKE $1 OR phone ILIKE $1 OR full_name ILIKE $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [like]
    );
    res.json({ success: true, items: rows });
  } catch (e) {
    console.error('[notify] search-users error:', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ============== Notifications (Inbox) ============== */
// POST /api/admin/notify/notifications
// Body: { title, body?, type?, priority?, expiresAt? | duration?, target:{mode:'all'|'uids'|'segment', uids?, segment?, options?} }
router.post('/notifications', ensureAdmin, async (req, res) => {
  const { title, body = '', type = 'info', priority = 0, expiresAt, duration, target } = req.body || {};
  if (!title) return res.status(400).json({ success: false, msg: 'title required' });

  const exp = computeExpiry({ expiresAt, duration });
  const createdBy = req.session.admin?.email || 'admin';
  let targetUIDs = [];

  try {
    // Determine target UIDs
    if (!target || target.mode === 'all') {
      const { rows } = await pool.query(`SELECT uid::text AS uid FROM users`);
      targetUIDs = rows.map(r => r.uid);
    } else if (target.mode === 'uids') {
      targetUIDs = (Array.isArray(target.uids) ? target.uids : []).map(String);
      if (!targetUIDs.length) throw new Error('uids empty');
    } else if (target.mode === 'segment') {
      targetUIDs = await segmentUIDs(target.segment, target.options || {});
      if (!targetUIDs.length) throw new Error('segment yields 0 users');
    } else {
      throw new Error('invalid target.mode');
    }

    // Insert in chunks
    const chunkSize = 500;
    let inserted = 0;
    for (let i = 0; i < targetUIDs.length; i += chunkSize) {
      const chunk = targetUIDs.slice(i, i + chunkSize);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO notifications (uid, title, body, type, priority, expires_at, created_by)
           SELECT t.uid, $1, $2, $3, $4, $5, $6
           FROM unnest($7::text[]) AS t(uid)`,
          [title, body, type, priority, exp, createdBy, chunk]
        );
        await client.query('COMMIT');
        inserted += chunk.length;
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch {}
        console.error('[notify] chunk insert error:', e.message);
      } finally {
        client.release();
      }
    }

    hub.sendToMany(targetUIDs, 'refresh', {});
    res.json({ success: true, inserted, targeted: targetUIDs.length });

  } catch (e) {
    console.error('[notify] notifications error:', e);
    res.status(500).json({ success: false, msg: 'Failed to create notifications', error: e.message });
  }
});

/* ============== Announcements (Banner) ============== */
// POST /api/admin/notify/announcements
// Body: { message, priority?, startsAt?, expiresAt? | duration?, audience:'all'|'uids'|'segment', uids?, segment?, options? }
router.post('/announcements', ensureAdmin, async (req, res) => {
  const {
    message, priority = 0, startsAt = null,
    expiresAt, duration, audience = 'all', uids = [], segment = null, options = {}
  } = req.body || {};
  if (!message) return res.status(400).json({ success: false, msg: 'message required' });

  const exp = computeExpiry({ expiresAt, duration });
  const started = startsAt ? new Date(startsAt) : new Date();
  const createdBy = req.session.admin?.email || 'admin';
  let target_uids = null;

  try {
    if (audience === 'uids') {
      target_uids = (Array.isArray(uids) ? uids : []).map(String);
      if (!target_uids.length) return res.status(400).json({ success: false, msg: 'uids required' });
    } else if (audience === 'segment') {
      const list = await segmentUIDs(segment, options);
      if (!list.length) return res.status(400).json({ success: false, msg: 'segment selected 0 users' });
      target_uids = list.map(String);
    }

    const storedAudience = target_uids ? 'uids' : 'all';
    const { rows } = await pool.query(
      `INSERT INTO announcements (message, audience, target_uids, priority, starts_at, expires_at, active, created_by)
       VALUES ($1,$2,$3::text[],$4,$5,$6,TRUE,$7) RETURNING id`,
      [message, storedAudience, target_uids, priority, started, exp, createdBy]
    );
    const id = rows[0].id;

    if (target_uids) hub.sendToMany(target_uids, 'announcement', { id });
    else hub.broadcast('announcement', { id });

    res.json({ success: true, id });
  } catch (e) {
    console.error('[notify] announcements error:', e);
    res.status(500).json({ success: false, msg: 'Failed to create announcement', error: e.message });
  }
});

// GET /api/admin/notify/announcements
router.get('/announcements', ensureAdmin, async (_req, res) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM announcements ORDER BY created_at DESC LIMIT 200`);
    res.json({ success: true, items: rows });
  } catch (e) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/admin/notify/announcements/:id/deactivate
router.post('/announcements/:id/deactivate', ensureAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ success: false, msg: 'invalid id' });
  await pool.query(`UPDATE announcements SET active=FALSE WHERE id=$1`, [id]);
  res.json({ success: true });
});

// DELETE /api/admin/notify/announcements/:id
router.delete('/announcements/:id', ensureAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ success: false, msg: 'invalid id' });
  await pool.query(`DELETE FROM announcements WHERE id=$1`, [id]);
  res.json({ success: true });
});

module.exports = router;
