'use strict';
const router = require('express').Router(),
  limit = require('express-rate-limit'),
  { pool } = require('../../db');
const { check, int, calculate, controlling } = require('./pricing'),
  { rows, one, revision, verified, event, reason } = require('./store'),
  { providers, networks } = require('./adapters');
const { manage } = require('./manage');
const cfg = () => require('../../email/config').config();
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const a = req.session?.admin,
    owner = cfg().owner;
  if (
    !owner ||
    !a ||
    a.role !== 'admin' ||
    a.email !== owner ||
    !Number.isFinite(a.loginTime) ||
    Date.now() - a.loginTime >= 28800000 ||
    a.loginTime > Date.now() + 1000 ||
    (req.method !== 'GET' && (req.get('x-ia-console') !== '1' || !req.is('application/json')))
  )
    return res.status(403).json({ msg: 'Owner sign-in required.' });
  next();
});
const wrap = (f) => async (req, res) => {
  try {
    res.json({ success: true, ...(await f(req, req.session.admin.email)) });
  } catch (e) {
    if (!e.publicStatus) console.warn('Plan centre', e.code || e.name);
    res.status(e.publicStatus || 503).json({
      success: false,
      msg: e.publicStatus ? e.message : 'Catalogue unavailable. Check migration 012 and service permissions.',
    });
  }
};
const page = (q) => int(Number(q.page || 1), 1, 100000);
router.get(
  '/overview',
  wrap(async () => {
    const service =
      (await one(pool, "select enabled from cafe_ops.switches where service='data'"))?.enabled === true;
    const health = (await rows(pool, 'select * from cafe_ops.dp_providers order by id')).map((p) => {
      const { verified: secret, lease, ...safe } = p,
        a = providers.get(p.id);
      return {
        ...safe,
        settings: require('./adapters').resolveSettings(p.id, p.settings),
        label: a?.label,
        env: a?.env,
        key: !!a?.key()?.trim(),
        authenticated: verified(p),
      };
    });
    const groups = await rows(
      pool,
      `select provider,network,category,count(*)::int total,count(*) filter(where active)::int active,count(*) filter(where sellable)::int live,count(*) filter(where not approved)::int pending,count(*) filter(where not available)::int unavailable,count(*) filter(where cost is null)::int unverified,count(*) filter(where increased)::int increased,count(*) filter(where stale)::int stale,count(*) filter(where profit='loss')::int loss,count(*) filter(where profit='low')::int low,count(*) filter(where profit='zero')::int zero,count(*) filter(where blocked)::int blocked,count(*) filter(where web is null or api is null or web<=0 or api<=0)::int unpriced,count(*) filter(where missing)::int missing,count(*) filter(where not approved and created>=now()-interval '7 days')::int fresh from cafe_ops.dp_plans group by 1,2,3 order by 1,2,3`,
    );
    for (const g of groups) if (!health.find((p) => p.id === g.provider)?.authenticated) g.live = 0;
    const legacy = await rows(
      pool,
      `select provider,count(*)::int total,count(*) filter(where active)::int active from public.api247_data_plans where provider in ('VTU 2','VTU 3') group by 1`,
    );
    const gates = await rows(pool, 'select * from cafe_ops.dp_gates where blocked');
    const recent = await rows(
      pool,
      `select at,kind,provider,reason,id,actor from cafe_ops.dp_events order by seq desc limit 10`,
    );
    const alerts = await rows(
      pool,
      `select at,provider,reason,id from cafe_ops.dp_events where kind='alert' order by seq desc limit 8`,
    );
    return {
      health,
      legacy,
      groups,
      gates,
      recent,
      alerts,
      networks,
      service,
      rev: await revision(pool),
      jobs: process.env.JOBS_ENABLED === 'true',
      checkout: process.env.CHECKOUT_ENABLED === 'true',
      api: process.env.FULFILL_UPSTREAM === 'true',
    };
  }),
);
router.get(
  '/saved',
  wrap(async (req) => {
    const offset = (page(req.query) - 1) * 30;
    const items = await rows(
      pool,
      `select l.id,l.provider,l.name,l.network_name,l.validity,l.data_plan::text code,l.user_price,l.api_user_price,l.active,exists(select 1 from cafe_ops.dp_sources s join cafe_ops.dp_providers p on s.provider=p.id where p.alias=l.provider and s.network=l.network_id and s.code=l.data_plan::text and not s.missing) matched from public.api247_data_plans l where l.provider in ('VTU 2','VTU 3') order by l.id limit 31 offset $1`,
      [offset],
    );
    return { items: items.slice(0, 30), more: items.length > 30 };
  }),
);
router.get(
  '/plans',
  wrap(async (req) => {
    const q = req.query,
      conds = ['true'],
      args = [];
    const add = (sql, v) => {
      args.push(v);
      conds.push(sql.replaceAll('?', `$${args.length}`));
    };
    for (const k of [
      'provider',
      'category',
      'validity',
      'network',
      'profit',
      'active',
      'available',
      'approved',
      'missing',
      'increased',
      'stale',
      'id',
    ])
      if (q[k]) add(`${k}=?`, q[k]);
    if (q.min) add('web>=?', int(+q.min));
    if (q.max) add('web<=?', int(+q.max));
    if (q.q) {
      const find = String(q.q).slice(0, 90);
      add(
        `(to_tsvector('simple',name) @@ plainto_tsquery('simple',?::text) or strpos(lower(concat_ws(' ',name,volume,category,provider,code,id,validity,web/100.0,api/100.0,quote/100.0,(array['MTN','Glo','9mobile','Airtel'])[network])),lower(?::text))>0)`,
        find,
      );
    }
    const rules = await rows(pool, 'select * from cafe_ops.dp_rules where enabled');
    const result = await rows(
      pool,
      `select *,count(*) over()::int total from cafe_ops.dp_plans where ${conds.join(' and ')} order by priority,id limit 30 offset ${(page(q) - 1) * 30}`,
      args,
    );
    return {
      total: result[0]?.total || 0,
      items: result.map((r) => {
        const { verified: secret, settings, ...p } = r;
        p.sellable = p.sellable && verified(r);
        p.controllers = ['web', 'api'].map((ch) =>
          p['manual_' + ch] ? 'manual' : controlling(rules, p, ch) || 'none',
        );
        return p;
      }),
    };
  }),
);
router.get(
  '/log',
  wrap(async (req) => {
    const q = req.query,
      offset = (page(q) - 1) * 30;
    const source = {
      rules: 'select * from cafe_ops.dp_rules order by seq desc',
      snapshots:
        "select seq,at,actor,reason,rev,coalesce(jsonb_array_length(nullif(state->'plans','null'::jsonb)),0) plans from cafe_ops.dp_backups order by seq desc",
      orders: `select o.at,o.id,o.reference,o.channel,o.amount,o.snapshot->>'provider' provider,o.snapshot->>'cost' cost,x.actual,x.state,x.attempts,x.checked from cafe_ops.dp_orders o join cafe_ops.dp_checks x using(reference) order by o.at desc`,
      sync: `select * from cafe_ops.dp_events where kind in ('sync','test') order by seq desc`,
      price: `select * from cafe_ops.dp_events where kind in ('price','alert','cost-evidence') order by seq desc`,
      history: `select * from cafe_ops.dp_events order by seq desc`,
    };
    check(Object.hasOwn(source, q.kind));
    return { items: await rows(pool, `${source[q.kind]} limit 30 offset ${offset}`) };
  }),
);
router.get(
  '/snapshot/:id',
  wrap(async (req) => {
    const result = await one(pool, 'select * from cafe_ops.dp_backups where seq=$1', [
      int(+req.params.id, 1),
    ]);
    check(result, 'Not found', 404);
    return { result };
  }),
);
router.post(
  '/calculate',
  wrap((req) => calculate(req.body.cost, req.body.fees, req.body)),
);
for (const op of ['preview', 'commit'])
  router.post(
    '/' + op,
    wrap((req, actor) => manage(pool, actor, req.body, op === 'commit')),
  );
const rate = limit({
  windowMs: 60000,
  max: 8,
  message: { msg: 'Please wait a minute before another provider check.' },
});
router.post(
  '/sync',
  rate,
  wrap(async (req, actor) => {
    const { provider, reason: why, test } = req.body;
    return require('./sync').sync(pool, { id: provider, actor, why, test: test === true });
  }),
);
router.post(
  '/verify-debit',
  rate,
  wrap(async (req, actor) => {
    const id = int(req.body.id, 1, 2147483647),
      ref = String(req.body.reference || '');
    check(/^[a-zA-Z0-9_-]{5,100}$/.test(ref), 'Enter the original provider reference.');
    const p = await one(pool, "select * from cafe_ops.dp_plans where id=$1 and provider='2fast'", [id]);
    check(p && verified(p) && !p.stale, 'Refresh 2FAST first.');
    const historic = await rows(
      pool,
      `select customer_id as phone from api_transactions where category='data' and status='completed-api' and meta_data->>'provider_request_id'=$1 and meta_data->>'provider'=$2 and meta_data->>'network_id'=$3 and meta_data->>'data_plan'=$4 limit 2`,
      [ref, p.alias, String(p.network), p.code],
    );
    const current = await one(
      pool,
      `select snapshot->>'phone' phone from cafe_ops.dp_orders join cafe_ops.dp_checks using(reference) where state='delivered' and reference=$1 and sid=$2 and snapshot->'metadata'=$3::jsonb`,
      [ref, p.sid, p.metadata],
    );
    const phone = current?.phone || (historic.length === 1 && historic[0].phone);
    check(
      typeof phone === 'string' && phone.length >= 10,
      'No unique completed local order for this mapping.',
    );
    const why = reason(req.body.reason);
    await event(pool, 'verify-debit', actor, why, p.provider, p.id, { reference: ref });
    const result = await require('./orders').history({
      reference: ref,
      phone,
      provider: p.provider,
      network: p.network,
      category: p.category,
      volume: p.volume,
      auth: p.settings.auth,
    });
    check(
      result.state === 'delivered' && result.actual,
      'Wallet debit could not be verified. No cost changed.',
      409,
    );
    await event(pool, 'debit-proof', actor, why, p.provider, p.id, {
      reference: ref,
      actual: result.actual,
      metadata: p.metadata,
    });
    return {
      reference: ref,
      actual: result.actual,
      amountNGN: (result.actual / 100).toFixed(2),
      note: 'Matched wallet history. Review before applying as cost.',
    };
  }),
);
router.post(
  '/review',
  rate,
  wrap(async (req, actor) => {
    const ref = String(req.body.reference);
    check(/^D[0-9a-f]{32}$/.test(ref));
    await event(pool, 'review', actor, reason(req.body.reason), null, null, { reference: ref });
    await require('./orders').review(pool, ref);
    return await one(pool, 'select state from cafe_ops.dp_checks where reference=$1', [ref]);
  }),
);
module.exports = router;
