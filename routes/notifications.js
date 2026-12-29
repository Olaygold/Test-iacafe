// routes/notifications.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const handle=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
const hub = require('../lib/notifyHub');

function requireUser(req, res, next){
  if (!req.session?.user?.uid) return res.status(401).json({ success:false, msg:'Unauthorized' });
  next();
}

async function unreadCount(uid){
  const u = String(uid);
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS c
     FROM notifications
     WHERE uid=$1 AND read_at IS NULL
       AND (expires_at IS NULL OR expires_at > NOW())`,
    [u]
  );
  return rows[0]?.c || 0;
}

// List notifications
router.get('/', requireUser, handle(async (req, res) => {
  const uid = String(req.session.user.uid);
  const limit = Math.min(Math.max(parseInt(req.query.limit,10)||20,1),100);
  const { rows } = await pool.query(
    `SELECT id, title, body, type, priority, read_at, created_at, expires_at, data
     FROM notifications
     WHERE uid=$1 AND (expires_at IS NULL OR expires_at > NOW())
     ORDER BY created_at DESC
     LIMIT $2`,
    [uid, limit]
  );
  res.json(rows);
}));

// Mark all read
router.post('/mark-all-read', requireUser, handle(async (req, res) => {
  const uid = String(req.session.user.uid);
  await pool.query(`UPDATE notifications SET read_at=NOW() WHERE uid=$1 AND read_at IS NULL`, [uid]);
  const c = await unreadCount(uid);
  hub.sendTo(uid, 'unread', { count:c });
  res.json({ success:true });
}));

// Mark single read
router.post('/:id/read', requireUser, handle(async (req, res) => {
  const uid = String(req.session.user.uid);
  const id = +req.params.id;
  await pool.query(`UPDATE notifications SET read_at=NOW() WHERE id=$1 AND uid=$2 AND read_at IS NULL`, [id, uid]);
  const c = await unreadCount(uid);
  hub.sendTo(uid, 'unread', { count:c });
  res.json({ success:true });
}));

// SSE stream
router.get('/stream', requireUser, handle(async (req, res) => {
  const uid = String(req.session.user.uid);
  res.setHeader('Content-Type','text/event-stream');
  res.setHeader('Cache-Control','no-store,no-transform');
  res.setHeader('Connection','keep-alive');
  res.setHeader('X-Accel-Buffering','no');
  res.flushHeaders?.();
  const c = await unreadCount(uid);
  res.write(`event: unread\ndata: ${JSON.stringify({count:c})}\n\n`);
  hub.addClient(uid, res);
}));

module.exports = router;
