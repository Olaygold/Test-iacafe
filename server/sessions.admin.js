'use strict';
const router = require('express').Router();
const { pool } = require('../db');
const { atomic } = require('../lib/settle');
const { writeLog } = require('./operations');
const handle = "encode(sha256(convert_to(sid,'UTF8')),'hex')";
router.use((req, res, next) => (req.actor?.owner ? next() : res.sendStatus(403)));
router.get('/', async (req, res) => {
  const page = Number(req.query.page || 1),
    pageSize = Number(req.query.pageSize || 20);
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 10000 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 200
  )
    return res.sendStatus(400);
  const [column, dir] = String(req.query.sort || '').split(':');
  try {
    const { rows } = await pool.query(
      `SELECT ${handle} AS handle, expire,sid=$4 AS current,
 sess->'user'->>'uid' AS uid,coalesce(sess->'user'->>'email',sess->'admin'->>'email') AS email,
 sess->'user'->>'fullName' AS name,count(*) OVER() AS total
 FROM public.session WHERE expire>now() AND ($1='' OR sess->'user'->>'uid'=$1 OR (sess->'user'->>'email') ILIKE $1||'%' OR (sess->'admin'->>'email') ILIKE $1||'%' OR ${handle} LIKE $1||'%')
 ORDER BY ${column === 'sid' ? 'handle' : 'expire'} ${dir === 'asc' ? 'ASC' : 'DESC'},sid LIMIT $2 OFFSET $3`,
      [
        String(req.query.q || '')
          .trim()
          .slice(0, 254),
        pageSize,
        (page - 1) * pageSize,
        req.sessionID,
      ],
    );
    res.json({
      success: true,
      page,
      pageSize,
      total: Number(rows[0]?.total || 0),
      data: rows.map((r) => ({
        handle: r.handle,
        current: r.current,
        expire: r.expire,
        user: { uid: r.uid, email: r.email, fullName: r.name },
      })),
    });
  } catch {
    res.status(503).json({ success: false, msg: 'Sessions unavailable' });
  }
});
router.delete('/:handle', async (req, res) => {
  const reason = req.body?.reason;
  if (
    typeof reason !== 'string' ||
    reason.trim().length < 6 ||
    reason.length > 300 ||
    !/^\w{64}$/.test(req.params.handle)
  )
    return res.status(400).json({ success: false, msg: 'Reason and session reference required' });
  try {
    const applied = await atomic(pool, async (c) => {
      const r = await c.query(
        `UPDATE public.session SET expire=now() WHERE ${handle}=$1 AND sid<>$2 AND expire>now() RETURNING sess->'user'->>'uid' AS uid`,
        [req.params.handle, req.sessionID],
      );
      if (!r.rowCount) return false;
      await writeLog(
        c,
        req.actor.email,
        'session.revoked',
        r.rows[0].uid || req.params.handle.slice(0, 12),
        reason,
        null,
        null,
      );
      return true;
    });
    res.status(applied ? 200 : 409).json({ success: applied });
  } catch {
    res.status(503).json({ success: false, msg: 'Could not revoke session' });
  }
});
module.exports = router;
