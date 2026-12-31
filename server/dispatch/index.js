'use strict';
const express = require('express'),
  bcrypt = require('bcrypt'),
  limit = require('express-rate-limit'),
  W = require('./worker'),
  { P, pool, tx, one, need, wrap, same, ref, C, S, I, Q, L, N, conf, submit, log } = require('./core');
const limiter = (max) =>
  limit({
    windowMs: 60000,
    max,
    keyGenerator: (req) => String(req.api?.uid || req.session?.user?.uid || req.ip),
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, msg: 'Too many attempts. Wait a minute.' },
  });
const guard = limiter(12),
  cancelGuard = limiter(12),
  preview = limiter(30);
async function actor(req, api, secure) {
  const uid = api ? req.api?.uid : req.session?.user?.uid;
  need(uid, 'Sign in first.', 401);
  if (api)
    need(
      Array.isArray(req.api?.scopes) && req.api.scopes.includes('batches'),
      'Create an API key with the batches scope.',
      403,
    );
  else if (req.method !== 'GET') {
    same(req);
    need(req.get('X-IA-Batch') === '1', 'Reload first.', 403);
  }
  const row = await one(pool, 'SELECT pin,is_locked FROM users WHERE uid=$1', [uid]);
  need(row && !row.is_locked, 'Account unavailable.', 403);
  if (!api && secure)
    need(
      row.pin &&
        /^\d{4}$/.test(String(req.body?.pin)) &&
        (await bcrypt.compare(String(req.body.pin), row.pin)),
      'Check your wallet PIN.',
      403,
    );
  return {
    uid: String(uid),
    channel: api ? 'api' : 'web',
    key: api ? String(req.api.keyId) : null,
    hash: secure && !api ? row.pin : null,
  };
}
const overview = `SELECT s.id,s.request_id,s.channel,s.created,s.cancelled,s.spec->>'kind' AS kind,s.spec->>'network' AS network,s.spec->>'repeat' AS repeat,(s.spec->>'runs')::int AS runs,s.price->>'name' AS product,(s.price->>'unit')::int/100.0 AS unit_price,count(*)::int AS total,min(i.due) FILTER(WHERE i.state='scheduled') AS next_run,count(*) FILTER(WHERE i.state='scheduled')::int AS scheduled,count(*) FILTER(WHERE i.state='delivered')::int AS delivered,count(*) FILTER(WHERE i.state IN ('sending','pending','review'))::int AS pending,count(*) FILTER(WHERE i.state='skipped')::int AS skipped,count(*) FILTER(WHERE i.state='refunded')::int AS refunded FROM ${S} s JOIN ${I} i ON i.series=s.id`;
function client(api) {
  const router = express.Router(),
    scope = api ? " AND s.channel='api' " : ' ';
  router.post(
    '/quote',
    preview,
    wrap(async (req) => submit(await actor(req, api, false), req.body, false)),
  );
  router.post(
    '/',
    guard,
    wrap(async (req, res) => {
      const x = await submit(await actor(req, api, true), req.body, true);
      res.status(x.duplicate ? 200 : 202).json({ success: true, ...x });
    }),
  );
  router.get(
    '/',
    wrap(async (req) => {
      const u = await actor(req, api, false),
        page = Math.max(0, Math.min(100000, (parseInt(req.query.page) || 1) - 1));
      const a = await pool.query(
        `${overview} WHERE s.uid=$1 ${scope} GROUP BY s.id ORDER BY s.created DESC LIMIT 26 OFFSET $2`,
        [u.uid, page * 25],
      );
      const cfg = await conf();
      return { enabled: cfg.enabled, items: a.rows.slice(0, 25), more: a.rows.length > 25 };
    }),
  );
  router.get(
    '/:id',
    wrap(async (req) => {
      const u = await actor(req, api, false),
        id = ref(req.params.id);
      const batch = await one(pool, `${overview} WHERE s.uid=$1 AND s.id=$2 ${scope} GROUP BY s.id`, [
        u.uid,
        id,
      ]);
      need(batch, 'Batch not found.', 404);
      const items = (
        await pool.query(
          `SELECT ref AS item_id,run,phone,due,state,reason,updated FROM ${I} WHERE series=$1 ORDER BY run,phone`,
          [id],
        )
      ).rows;
      return { batch, items };
    }),
  );
  router.post(
    '/:id/cancel',
    cancelGuard,
    wrap(async (req) => {
      const u = await actor(req, api, true),
        id = ref(req.params.id);
      return tx(async (c) => {
        const z = await one(
          c,
          `UPDATE ${S} s SET cancelled=coalesce(s.cancelled,now()) WHERE uid=$1 AND id=$2 ${scope} RETURNING id`,
          [u.uid, id],
        );
        need(z, 'Batch not found.', 404);
        const a = await c.query(
          `UPDATE ${I} SET state='cancelled',updated=now(),reason='cancelled_by_owner' WHERE series=$1 AND state='scheduled'`,
          [id],
        );
        await log(c, id, 'cancelled', String(a.rowCount), u.channel);
        return { cancelled: a.rowCount };
      });
    }),
  );
  return router;
}
const admin = express.Router();
admin.use((req, res, next) => {
  if (req.session?.admin?.role !== 'admin') return res.status(403).json({ msg: 'Admin required.' });
  if (req.method !== 'GET') {
    try {
      same(req);
      need(req.get('X-IA-Batch') === '1', 'Refresh first.');
    } catch {
      return res.status(403).json({ msg: 'Refresh first.' });
    }
  }
  next();
});
admin.get(
  '/',
  wrap(async (req) => {
    const cfg = await conf(),
      filter = String(req.query.q || '')
        .trim()
        .slice(0, 120),
      state = String(req.query.state || '').slice(0, 32),
      page = Math.min(10000, Math.max(0, parseInt(req.query.page) || 0));
    const rows = (
      await pool.query(
        `SELECT q.id::text,q.origin,q.source_id,q.ref,q.provider,q.kind,q.state,q.reason,q.seen_success,q.created,q.tries,q.due,q.checked,q.uid,(s.price->>'unit')::numeric/100 AS debit,right(q.phone,4) AS suffix,i.series,s.request_id FROM ${Q} q LEFT JOIN ${I} i ON q.origin='batch' AND i.ref=q.source_id LEFT JOIN ${S} s ON s.id=i.series WHERE ($1='' OR strpos(lower(concat_ws(' ',q.ref,q.uid,q.source_id,q.phone,i.series,s.request_id,q.provider)),lower($1))>0) AND ($2='' OR q.state=$2) ORDER BY q.id DESC LIMIT 51 OFFSET $3`,
        [filter, state, page * 50],
      )
    ).rows;
    const totals = (
      await pool.query(
        `SELECT state,count(*)::int n FROM ${I} WHERE updated>=now()-interval '24 hours' OR state IN ('scheduled','sending','pending','review') GROUP BY state`,
      )
    ).rows;
    const attention = await one(
      pool,
      `SELECT count(*)::int n FROM ${Q} WHERE state IN ('matched','review') OR state IN ('pending','checking','sending') AND created<now()-interval '30 minutes'`,
    );
    const logbook = (
      await pool.query(`SELECT ref,event,detail,actor,created FROM ${L} ORDER BY id DESC LIMIT 25`)
    ).rows;
    const notices = await one(pool, `SELECT count(*)::int n FROM ${N} WHERE due IS NOT NULL AND tries>=8`);
    const recent = (
      await pool.query(
        `${overview.replace('SELECT s.id', 'SELECT s.uid,s.id')} GROUP BY s.id ORDER BY s.created DESC LIMIT 100`,
      )
    ).rows;
    const health = (
      await pool.query(
        `SELECT provider,count(*) FILTER(WHERE state IN ('review','matched'))::int AS review,count(*) FILTER(WHERE state IN ('checking','pending','sending','waiting'))::int AS open,max(checked) AS checked FROM ${Q} GROUP BY provider ORDER BY provider`,
      )
    ).rows;
    return {
      health,
      recent,
      config: cfg,
      ready: ['VTU 2', 'VTU 3', 'VTU 4'].filter(P.ready),
      rows: rows.slice(0, 50),
      more: rows.length > 50,
      totals,
      attention: attention.n,
      failedNotices: notices.n,
      logbook,
    };
  }),
);
admin.post(
  '/',
  wrap(async (req) =>
    tx(async (c) => {
      const b = req.body,
        a = req.session.admin.email || 'admin',
        cfg = await conf(c, 'FOR UPDATE');
      if (b.action === 'settings') {
        need(cfg.revision === b.revision, 'Refresh before saving.', 409);
        need(
          ['enabled', 'verify', 'settle', 'refunds'].every((k) => typeof b[k] === 'boolean') &&
            ['VTU 2', 'VTU 3'].includes(b.air),
          'Check settings.',
        );
        need(!b.settle || b.verify, 'Enable verification before automatic settlement.');
        need(!b.refunds || b.settle, 'Automatic reversals require settlement.');
        need(
          !b.enabled || (b.verify && P.ready(b.air)),
          'Enable verification and configure the selected airtime provider first.',
        );
        const pace = b.pace ?? cfg.pace,
          delays = b.delays ?? cfg.delays;
        need(
          Number.isInteger(pace) &&
            pace >= 1 &&
            pace <= 60 &&
            Array.isArray(delays) &&
            delays.length >= 2 &&
            delays.length <= 20 &&
            delays.every((x) => Number.isInteger(x) && x >= 5 && x <= 86400),
          'Use a 1–60 second throttle and 2–20 delays of 5–86400 seconds.',
        );
        await c.query(
          `UPDATE ${C} SET pace=$6,delays=$7,enabled=$1,verify=$2,settle=$3,refunds=$4,air=$5,revision=revision+1`,
          [b.enabled, b.verify, b.settle, b.refunds, b.air, pace, delays],
        );
        await log(
          c,
          'settings',
          'settings',
          JSON.stringify({
            sales: b.enabled,
            pace,
            delays,
            verify: b.verify,
            settle: b.settle,
            refunds: b.refunds,
            air: b.air,
          }),
          a,
        );
        return { saved: true };
      }
      if (b.action === 'retry_hooks') {
        const n = await c.query(
          `UPDATE webhook_outbox SET status='queued',attempts=0,next_attempt_at=now(),updated_at=now() WHERE ctid IN (SELECT ctid FROM webhook_outbox WHERE status='dead' AND left(payload->>'id',13)='evt_dispatch_' ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED)`,
        );
        await log(c, 'hooks', 'retry', String(n.rowCount), a);
        return { queued: n.rowCount };
      }
      if (b.action === 'retry_notices') {
        const n = await c.query(`UPDATE ${N} SET due=now(),tries=0 WHERE tries>=8 AND due IS NOT NULL`);
        await log(c, 'notices', 'retry', String(n.rowCount), a);
        return { queued: n.rowCount };
      }
      if (b.action === 'check' || b.action === 'all') {
        need(cfg.verify, 'Turn on verification first.');
        const r = await c.query(
          `WITH picks AS (SELECT id FROM ${Q} WHERE provider IN ('VTU 2','VTU 3','247 PIN') AND state IN ('pending','waiting','matched','review') AND ($1::text IS NULL OR id::text=$1) AND (checked IS NULL OR checked<now()-interval '15 seconds') ORDER BY checked NULLS FIRST LIMIT 100 FOR UPDATE SKIP LOCKED) UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picks WHERE picks.id=q.id`,
          [b.action === 'all' ? null : String(b.id)],
        );
        await log(c, String(b.id || 'all'), 'requested_lookup', String(r.rowCount), a);
        return { queued: r.rowCount };
      }
      need(
        ['delivered', 'refunded'].includes(b.action) &&
          typeof b.proof === 'string' &&
          b.proof.trim().length >= 10 &&
          b.proof.length <= 150,
        'Enter provider evidence (10–150 characters).',
      );
      const x = await one(
        c,
        `SELECT * FROM ${Q} WHERE id::text=$1 AND origin='batch' AND state IN ('review','matched','pending') AND created<now()-interval '10 minutes' FOR UPDATE`,
        [String(b.id)],
      );
      need(
        x && b.confirm === x.ref,
        'Check the reference. Manual settlement requires an unresolved batch item at least 10 minutes old.',
        409,
      );
      need(
        !((x.seen_success || x.state === 'matched') && b.action === 'refunded'),
        'A successful receipt cannot be refunded here.',
        409,
      );
      await W.settle(c, x, b.action, 'verified_by_admin');
      await c.query(`UPDATE ${Q} SET state=$2,due=NULL,reason='verified_by_admin' WHERE id=$1`, [
        x.id,
        b.action,
      ]);
      await log(c, x.ref, b.action, b.proof.trim(), a);
      return { saved: true };
    }),
  ),
);
module.exports = { admin, api: client(true), web: client(false), start: W.start };
