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
const overview = `SELECT s.id,s.feature,s.request_id,s.channel,s.created,s.cancelled,s.spec->>'kind' AS kind,s.spec->>'network' AS network,s.spec->>'repeat' AS repeat,(s.spec->>'runs')::int AS runs,s.price->>'name' AS product,(s.price->>'unit')::int/100.0 AS unit_price,count(*)::int AS total,min(i.due) FILTER(WHERE i.state='scheduled') AS next_run,count(*) FILTER(WHERE i.state='scheduled')::int AS scheduled,count(*) FILTER(WHERE i.state='delivered')::int AS delivered,count(*) FILTER(WHERE i.state IN ('sending','pending','review'))::int AS pending,count(*) FILTER(WHERE i.state='skipped')::int AS skipped,count(*) FILTER(WHERE i.state='refunded')::int AS refunded FROM ${S} s JOIN ${I} i ON i.series=s.id`;
function client(api, mode) {
  const router = express.Router(),
    scope = (api ? " AND s.channel='api' " : ' ') + (mode ? ` AND s.feature='${mode}' ` : '');
  router.post(
    '/quote',
    preview,
    wrap(async (req) => submit(await actor(req, api, false), req.body, false, mode)),
  );
  router.post(
    '/',
    guard,
    wrap(async (req, res) => {
      const x = await submit(await actor(req, api, true), req.body, true, mode);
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
      return {
        enabled: mode === 'schedule' ? cfg.scheduler : cfg.enabled,
        scheduler: cfg.scheduler,
        items: a.rows.slice(0, 25),
        more: a.rows.length > 25,
      };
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
require('./inspect').install(admin, limiter(12));
admin.post(
  '/verify',
  limiter(12),
  wrap(async (req) => {
    const id = String(req.body?.id || '');
    need(/^[1-9]\d{0,17}$/.test(id), 'Select a tracked order.');
    const ran = await W.check(id, req.session.admin.email || 'admin');
    const current = await one(pool, `SELECT state,reason,refund_value,due FROM ${Q} WHERE id=$1`, [id]);
    need(current, 'Order not found.', 404);
    return { ran, current };
  }),
);
require('./centre')(admin, overview);
admin.post(
  '/',
  wrap(async (req) =>
    tx(async (c) => {
      const b = req.body,
        a = req.session.admin.email || 'admin',
        cfg = await conf(c, 'FOR UPDATE');
      if (b.action === 'instant' || b.action === 'observe') {
        need(cfg.revision === b.revision, 'Refresh before saving.', 409);
        if (b.action === 'instant') {
          need(b.confirm === 'CREDIT_MISSING', 'Confirm the late delivery risk first.');
          need(
            cfg.sources.some((s) => ['web', 'api'].includes(s)) &&
              cfg.gateways.some((g) => ['VTU 2', 'VTU 3'].includes(g)),
            'No eligible provider or source configured.',
          );
          return require('./instant').enable(c, cfg, a);
        }
        await c.query(
          `UPDATE ${C} SET settle=false,retail_refunds=false,engine_services=array_remove(engine_services,'policy:instant'),revision=revision+1 WHERE singleton`,
        );
        await log(c, 'settlement', 'monitor', 'Automatic settlement paused', a);
        return { saved: true };
      }
      if (b.action === 'switch') {
        need(cfg.revision === b.revision, 'Refresh before saving.', 409);
        need(['bulk', 'schedule'].includes(b.feature) && typeof b.on === 'boolean', 'Select a feature.');
        need(!b.on || cfg.verify, 'Enable verification in Transaction Automation first.');
        await c.query(
          `UPDATE ${C} SET ${b.feature === 'bulk' ? 'enabled' : 'scheduler'}=$1,revision=revision+1`,
          [b.on],
        );
        await log(c, b.feature, b.on ? 'enabled' : 'paused', '', a);
        return { saved: true };
      }
      if (b.action === 'settings') {
        need(cfg.revision === b.revision, 'Refresh before saving.', 409);
        need(
          ['verify', 'settle', 'refunds'].every((k) => typeof b[k] === 'boolean'),
          'Check settings.',
        );
        need(!b.settle || b.verify, 'Enable verification before automatic settlement.');
        need(!b.refunds || b.settle, 'Automatic reversals require verified completion.');
        need(
          b.verify || (!cfg.enabled && !cfg.scheduler),
          'Pause Bulk and Scheduler separately before turning off verification.',
        );
        const services = b.services ?? cfg.engine_services.filter((k) => !k.startsWith('policy:')),
          retail = b.retail_refunds ?? false,
          minutes = b.missing_minutes ?? cfg.missing_minutes,
          checks = b.missing_checks ?? cfg.missing_checks;
        need(
          Array.isArray(services) &&
            (!b.verify || services.length) &&
            services.every((k) => require('./services').registered(k)),
          'Select supported services.',
        );
        need(
          typeof retail === 'boolean' && (!retail || b.settle),
          'Website and API reversals require completion enabled.',
        );
        need(
          Number.isInteger(minutes) &&
            minutes >= 5 &&
            minutes <= 1440 &&
            Number.isInteger(checks) &&
            checks >= 3 &&
            checks <= 15,
          'Use 3–15 checks and 5–1440 minutes.',
        );
        const direct = b.direct === true;
        need(!direct || retail, 'Automatic mode needs wallet settlement.');
        const terminal = b.terminal247 === true,
          fastTerminal = b.terminalFast === true;
        need(!fastTerminal || retail, 'Automatic failure refunds require retail settlement.');
        need(!terminal || retail, 'Terminal failure credits require verified retail refunds.');
        const sources = b.sources ?? cfg.sources,
          gateways = b.gateways ?? cfg.gateways;
        need(
          Array.isArray(sources) &&
            sources.every((x) => ['web', 'api', 'gift', 'bulk', 'schedule'].includes(x)) &&
            Array.isArray(gateways) &&
            gateways.every((x) => ['VTU 1', 'VTU 2', 'VTU 3', '247 PIN'].includes(x)),
          'Invalid verification scope.',
        );
        need(!b.verify || (sources.length && gateways.length), 'Select a source and a provider.');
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
          `UPDATE ${C} SET engine_services=$8,retail_refunds=$9,missing_minutes=$10,missing_checks=$11,pace=$6,delays=$7,sources=$1,verify=$2,settle=$3,refunds=$4,gateways=$5,revision=revision+1`,
          [
            sources,
            b.verify,
            b.settle,
            b.refunds,
            gateways,
            pace,
            delays,
            [
              ...services,
              ...(terminal ? ['policy:247-terminal'] : []),
              ...(fastTerminal ? ['policy:fast-terminal'] : []),
              ...(direct ? ['policy:direct'] : []),
            ],
            retail,
            minutes,
            checks,
          ],
        );
        await log(
          c,
          'settings',
          'settings',
          JSON.stringify({
            sources,
            gateways,
            pace,
            delays,
            verify: b.verify,
            settle: b.settle,
            refunds: b.refunds,
            services,
            retail,
            terminal,
            fastTerminal,
            direct,
            minutes,
            checks,
          }),
          a,
        );
        if (direct && b.verify && b.settle) {
          // A fresh lookup, not a settlement from stale cached evidence.
          await c.query(
            `WITH picked AS (SELECT id FROM ${Q} WHERE origin IN ('web','api') AND origin=ANY($1::text[]) AND provider=ANY($2::text[]) AND kind=ANY($3::text[]) AND kind IN ('airtime','data') AND NOT blocked AND lease IS NULL AND created>now()-interval '30 days' AND ((state='review' AND NOT seen_success AND reason IN ('checks_exhausted','provider_failed_verify_refund','provider_failed_server_error_verify_refund','credentials_unavailable','history_lookup_failed','reversal_needs_review')) OR (state='matched' AND reason='verification_only')) ORDER BY id DESC LIMIT 500 FOR UPDATE SKIP LOCKED) UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picked WHERE picked.id=q.id`,
            [sources, gateways, services],
          );
        }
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
          `WITH picks AS (SELECT id FROM ${Q} WHERE kind=ANY($4::text[]) AND provider IN ('VTU 1','VTU 2','VTU 3','247 PIN') AND provider=ANY($2::text[]) AND (CASE WHEN origin='batch' THEN (SELECT s.feature FROM cafe_ops.dispatch_items i JOIN cafe_ops.dispatch_series s ON s.id=i.series WHERE i.ref=source_id) ELSE origin END)=ANY($3::text[]) AND state IN ('pending','waiting','matched','review') AND ($1::text IS NULL OR id::text=$1) AND (checked IS NULL OR checked<now()-interval '15 seconds') AND lease IS NULL AND (reason IS DISTINCT FROM 'confirm_terminal_failure' OR due<=now()) AND (state<>'waiting' OR due>now()) ORDER BY checked NULLS FIRST LIMIT 500 FOR UPDATE SKIP LOCKED) UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picks WHERE picks.id=q.id`,
          [b.action === 'all' ? null : String(b.id), cfg.gateways, cfg.sources, cfg.engine_services],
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
        !((x.blocked || x.seen_success || x.state === 'matched') && b.action === 'refunded'),
        'Conflicting evidence or a successful receipt blocks this refund.',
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
module.exports = {
  admin,
  bulk: client(false, 'bulk'),
  schedule: client(false, 'schedule'),
  apiBulk: client(true, 'bulk'),
  apiSchedule: client(true, 'schedule'),
  api: client(true),
  web: client(false),
  start: W.start,
};
