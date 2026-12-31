'use strict';
const express = require('express');
const { providers, tiers, need, fail, tidy, key, sha, compare, preview } = require('./engine');
const feeds = require('./feeds');
const fields = [
  'network_id',
  'network_name',
  'provider',
  'data_plan',
  'name',
  'data_type',
  'volume',
  'validity',
  'telecom_price',
  'provider_price',
  ...tiers,
  'active',
];
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const digest = (v) => sha(canonical(v));
const one = async (c, sql, x) => (await c.query(sql, x)).rows[0];
async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '4s'");
    await c.query('LOCK TABLE public.api247_data_plans IN SHARE ROW EXCLUSIVE MODE');
    const value = await fn(c);
    await c.query('COMMIT');
    return value;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
async function columns(c) {
  const r = await c.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='api247_data_plans'`,
  );
  const cols = new Set(r.rows.map((x) => x.column_name));
  need(
    ['id', ...fields].every((k) => cols.has(k)),
    'Plan schema differs. Run the read-only check.',
    503,
  );
  return cols;
}
async function list(c, cols) {
  const optional = [
    'provider_plan_id',
    'provider_status',
    'sync_protected',
    'price_override',
    'provider_discount_pct',
    'sync_provider_price',
  ].filter((k) => cols.has(k));
  const r = await c.query(
    `SELECT p.id::text AS id,${[...fields, ...optional].map((k) => 'p.' + k).join(',')},m.methods,m.locked AS sync_lock FROM public.api247_data_plans p LEFT JOIN cafe_ops.pc_rules_v1 m ON m.plan_id=p.id::text WHERE p.provider=ANY($1::text[]) ORDER BY p.id`,
    [providers],
  );
  return r.rows.map((x) => {
    x.network_id = Number(x.network_id);
    x.data_plan = String(x.data_plan);
    x.locked = x.sync_lock ?? !!x.sync_protected;
    delete x.sync_lock;
    for (const k of ['telecom_price', 'provider_price', ...tiers]) if (x[k] != null) x[k] = Number(x[k]);
    return x;
  });
}
async function snapshot(c, rows, actor, label, n) {
  return (
    await one(
      c,
      `INSERT INTO cafe_ops.pc_snapshots_v1(actor,label,items,changes) VALUES($1,$2,$3::jsonb,$4) RETURNING id::text AS id`,
      [actor, label, JSON.stringify(rows), n],
    )
  ).id;
}
function prepare(cols, item, restore) {
  const p = item.after,
    old = item.before;
  const data = {};
  for (const k of fields) data[k] = p[k];
  if (cols.has('provider_plan_id'))
    data.provider_plan_id = restore ? p.provider_plan_id : old ? old.provider_plan_id : p.data_plan;
  if (cols.has('provider_status')) data.provider_status = p.provider_status ?? null;
  if (cols.has('sync_protected') && (restore || !old || old.locked !== p.locked))
    data.sync_protected = restore ? p.sync_protected : p.locked;
  if (cols.has('price_override') && (restore || !old || tiers.some((t) => p[t] !== old[t])))
    data.price_override = restore ? p.price_override : true;
  if (cols.has('sync_provider_price') && (restore || !old || p.provider_price !== old.provider_price))
    data.sync_provider_price = restore ? p.sync_provider_price : p.provider_price;
  // Legacy code uses the percentage PAID. The manager independently shows the discount OFF.
  if (
    cols.has('provider_discount_pct') &&
    (restore || !old || p.provider_price !== old.provider_price || p.telecom_price !== old.telecom_price)
  )
    data.provider_discount_pct = restore
      ? p.provider_discount_pct
      : p.telecom_price
        ? Number(((100 * p.provider_price) / p.telecom_price).toFixed(2))
        : 100;
  const keys = Object.keys(data).filter((k) => !old || data[k] !== old[k]);
  return { keys, data, p, old };
}
// Group equal column sets. A bulk action must not take two network round trips per plan.
async function save(c, cols, changes, restore) {
  const groups = new Map(),
    expected = new Map(),
    ids = new Map();
  for (const item of changes) {
    const row = prepare(cols, item, restore),
      k = (row.old ? 'update' : 'insert') + row.keys.join(',');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
    if (row.old) expected.set(row.p.id, row.p);
  }
  for (const group of groups.values()) {
    const { keys, old } = group[0];
    if (!keys.length) continue;
    const source = 'jsonb_populate_recordset(NULL::public.api247_data_plans,$1::jsonb) AS v';
    const records = group.map(({ p, data }) =>
      Object.fromEntries([...(old ? [['id', p.id]] : []), ...keys.map((k) => [k, data[k]])]),
    );
    const assignments = keys.map((k) => `${k}=v.${k}`);
    if (cols.has('last_updated')) assignments.push('last_updated=now()');
    const sql = old
      ? `UPDATE public.api247_data_plans AS t SET ${assignments.join(',')} FROM ${source} WHERE t.id=v.id`
      : `INSERT INTO public.api247_data_plans (${keys.join(',')}) SELECT ${keys.map((k) => 'v.' + k).join(',')} FROM ${source} RETURNING id::text,provider,network_id,data_plan`;
    const result = await c.query(sql, [JSON.stringify(records)]);
    need(result.rowCount === group.length, 'Plan no longer editable.', 409);
    if (!old) for (const x of result.rows) ids.set(key(x), x.id);
  }
  for (const { after: p, before } of changes)
    if (!before) {
      const id = ids.get(key(p));
      need(id, 'The database changed a vend code. Nothing saved.', 409);
      expected.set(id, p);
    }
  const rules = Array.from(expected, ([id, p]) => ({
    id,
    methods: p.methods ?? null,
    locked: p.locked,
  }));
  await c.query(
    `INSERT INTO cafe_ops.pc_rules_v1(plan_id,methods,locked) SELECT r->>'id',r->'methods',(r->>'locked')::boolean FROM jsonb_array_elements($1::jsonb) AS r ON CONFLICT(plan_id) DO UPDATE SET methods=excluded.methods,locked=excluded.locked`,
    [JSON.stringify(rules)],
  );
  const saved = new Map((await list(c, cols)).map((p) => [p.id, p]));
  for (const [id, p] of expected) {
    const actual = saved.get(id);
    need(
      actual &&
        [...fields, 'locked'].every((k) => actual[k] === p[k]) &&
        digest(actual.methods) === digest(p.methods ?? null),
      'Database values differ from the preview. Check types, precision and triggers. Nothing saved.',
      409,
    );
  }
}
async function sharedCode(c) {
  return (
    await one(
      c,
      `SELECT EXISTS (SELECT FROM pg_index WHERE indrelid='public.api247_data_plans'::regclass AND indisunique AND indisvalid AND indpred IS NULL AND indnkeyatts=2 AND pg_get_indexdef(indexrelid,1,true)='network_id' AND pg_get_indexdef(indexrelid,2,true)='data_plan') AS enabled`,
    )
  ).enabled;
}
async function evaluate(c, b, commit, actor) {
  const cols = await columns(c),
    rows = await list(c, cols),
    op = b.op;
  need(b.version === digest(rows), 'Catalogue changed. Reload and review again.', 409);
  need(op && typeof op === 'object', 'Choose an operation.');
  const extra = { shared: ['sync', 'edit'].includes(op.type) && (await sharedCode(c)) };
  if (op.type === 'sync') {
    const f = await one(
      c,
      `SELECT payload,note,fetched,lease, fetched>now()-interval '24 hours' AS fresh FROM cafe_ops.pc_feeds_v1 WHERE provider=$1 ${commit ? 'FOR UPDATE' : ''}`,
      [op.provider],
    );
    need(
      f && f.note === 'Ready' && !f.lease && f.fresh && digest(f.payload) === op.feedVersion,
      'Preview stale, incomplete or unavailable. Refresh it first.',
      409,
    );
    extra.feed = f.payload;
  }
  if (op.type === 'restore') {
    need(/^\d+$/.test(String(op.id)), 'Invalid snapshot');
    const snap = await one(c, 'SELECT items FROM cafe_ops.pc_snapshots_v1 WHERE id=$1', [op.id]);
    need(snap, 'Snapshot unavailable.', 404);
    extra.snapshot = snap.items;
  }
  const changes = preview(rows, op, extra),
    token = digest([b.version, op, changes]);
  if (!commit) return { token, changes };
  need(typeof b.token === 'string' && token === b.token, 'Preview changed. Review again.', 409);
  const label = {
    restore: 'Restore #' + op.id,
    edit: op.plan?.id ? 'Edit plan' : 'Add plan',
    sync: 'Sync ' + op.provider,
    toggle: op.value ? 'Enable plans' : 'Disable plans',
    category: 'Change category',
    bulk: 'Bulk pricing',
    lock: op.value ? 'Protect plans' : 'Release protection',
  }[op.type];
  const id = await snapshot(c, rows, actor, 'Before: ' + label, changes.length);
  await save(c, cols, changes, op.type === 'restore');
  return { count: changes.length, snapshot: id };
}
const errors = {
  '42P01': 'Manager tables missing. Check installation.',
  42501: 'Check the trusted database role and permissions.',
  23505: 'A plan with this ID already exists. No changes saved.',
  23502: 'A required database value is missing. Check the live schema.',
  23514: 'A database constraint rejected this change.',
  22001: 'A plan field is too long for the live schema.',
  '55P03': 'Catalogue busy. Reload and try again.',
};
module.exports = function mount(pool) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.session?.admin?.role !== 'admin')
      return res.status(403).json({ message: 'Admin required.' });
    if (req.method !== 'GET') {
      let ok = false;
      try {
        ok =
          req.method === 'POST' &&
          req.is('application/json') &&
          req.get('X-IA-Plans') === '1' &&
          (!req.get('origin') || new URL(req.get('origin')).host === req.get('host')) &&
          req.get('sec-fetch-site') !== 'cross-site';
      } catch {}
      if (!ok) return res.status(403).json({ message: 'Refresh the admin page first.' });
    }
    next();
  });
  const wrap = (fn) => async (req, res) => {
    try {
      res.json(
        await fn(
          req.body || {},
          String(req.session.admin.email || req.session.admin.id || 'admin'),
          req,
        ),
      );
    } catch (e) {
      if (!e.safe) console.error('[Plan centre]', e.code || 'unexpected');
      res.status(e.safe || 409).json({
        message: e.safe
          ? e.message
          : errors[e.code] ||
            'Unable to complete this operation. Reload and check the catalogue before retrying.',
      });
    }
  };
  router.get(
    '/',
    wrap(async () => {
      const rows = await list(pool, await columns(pool));
      const history = await pool.query(
        'SELECT id::text,actor,label,created_at,changes,jsonb_array_length(items) AS count FROM cafe_ops.pc_snapshots_v1 ORDER BY created_at DESC LIMIT 100',
      );
      const f = await pool.query(
        `SELECT provider,fetched,attempted,payload,CASE WHEN note='Ready' AND fetched<=now()-interval '24 hours' THEN 'Expired · fetch again' WHEN note='Fetching' AND lease<=now() THEN 'Interrupted · fetch again' ELSE note END AS note,jsonb_array_length(payload) AS count,coalesce(lease>now(),false) AS busy FROM cafe_ops.pc_feeds_v1 ORDER BY provider`,
      );
      need(f.rows.length === 3, 'Manager not ready. Check the installation and database role.', 503);
      const quotes = [];
      for (const x of f.rows) {
        if (x.note === 'Ready' && !x.busy) {
          x.report = x.payload[0]?._report;
          for (const o of x.payload)
            quotes.push({
              provider: x.provider,
              network_id: o.network_id,
              data_plan: o.data_plan,
              provider_price: o.provider_price,
              provider_status: o.provider_status,
            });
        }
        delete x.payload;
      }
      return { rows, version: digest(rows), history: history.rows, feeds: f.rows, quotes };
    }),
  );
  router.post(
    '/fetch',
    wrap(async (b) => ({ count: await feeds.refresh(pool, b.provider, false, b.rows) })),
  );
  router.post(
    '/offers',
    wrap(async (b) => {
      const f = await one(
        pool,
        `SELECT payload,note,fetched>now()-interval '24 hours' AS fresh FROM cafe_ops.pc_feeds_v1 WHERE provider=$1`,
        [b.provider],
      );
      need(f?.note === 'Ready' && f.fresh, 'Fetch a current catalogue first.');
      const rows = await list(pool, await columns(pool));
      need(digest(rows) === b.version, 'Catalogue changed. Reload first.', 409);
      return {
        offers: compare(f.payload, rows, await sharedCode(pool)),
        feedVersion: digest(f.payload),
      };
    }),
  );
  router.post(
    '/snapshot',
    wrap((b, actor) =>
      tx(pool, async (c) => {
        const rows = await list(c, await columns(c));
        need(digest(rows) === b.version, 'Catalogue changed. Reload first.', 409);
        return { id: await snapshot(c, rows, actor, tidy(b.label, 80), 0) };
      }),
    ),
  );
  router.post(
    '/review',
    wrap((b, actor) => evaluate(pool, b, false, actor)),
  );
  router.post(
    '/apply',
    wrap((b, actor) => tx(pool, (c) => evaluate(c, b, true, actor))),
  );
  return router;
};
module.exports.start = feeds.start;
