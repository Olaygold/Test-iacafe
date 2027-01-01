'use strict';
const settings = require('./settings');
const s = require('./store'),
  p = require('./providers'),
  express = require('express');
function check(ok, msg = 'Invalid request') {
  if (!ok) throw Object.assign(Error(msg), { expected: true });
}
module.exports = (pool) => {
  const r = express.Router();
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.session?.admin?.role !== 'admin') return res.sendStatus(403);
    if (
      req.method !== 'GET' &&
      (!req.is('application/json') ||
        req.get('X-IA-Settlement') !== '1' ||
        req.get('origin') !== req.protocol + '://' + req.get('host') ||
        ['cross-site', 'same-site'].includes(req.get('sec-fetch-site')))
    )
      return res.sendStatus(403);
    next();
  });
  const wrap = (fn) => async (req, res) => {
    try {
      const actor = req.session.admin.email || 'owner';
      res.json(await fn(req, actor));
    } catch (e) {
      if (!e.expected) console.error('[Settlement admin]', e.code || 'unavailable');
      res.status(e.expected ? 409 : 503).json({
        msg: e.expected ? e.message : 'Settlement database unavailable. Check migration and worker logs.',
      });
    }
  };
  r.get(
    '/special',
    wrap(async (req, actor) => {
      const info = await require('./special')(pool, req.query.key, req.query.page, req.query.q);
      await s.audit(pool, null, 'service_list', {}, actor);
      return info;
    }),
  );
  r.get(
    '/mode',
    wrap(() => ({ active: s.active() })),
  );
  r.get(
    '/',
    wrap(async (req, actor) => {
      const q = String(req.query.q || '')
          .trim()
          .slice(0, 150),
        page = Math.min(100000, Math.max(1, parseInt(req.query.page) || 1)),
        status = String(req.query.status || 'all'),
        channel = req.query.channel;
      const where = [],
        vals = [];
      const add = (sql, v) => {
        vals.push(v);
        where.push(sql.replaceAll('?', `$${vals.length}`));
      };
      if (q) add(`(x.uid=? or x.client_ref=? or x.alt=? or j.ref=? or f.refund_ref=?)`, q);
      if (channel !== 'ledger')
        where.push("(x.source='api' or coalesce(x.service,'') !~ '_api_(debit|credit)$')");
      if (['api', 'web'].includes(channel)) add('x.source=?', channel);
      if (status === 'held') where.push('x.held');
      else if (status === 'review') where.push("(x.held or j.state in ('review','observed'))");
      else if (status === 'awaiting') where.push("j.state in ('waiting','checking','queued')");
      else if (status === 'settled') where.push("j.state='complete'");
      else if (status === 'attempted') where.push('j.tries>0');
      else if (status === 'open')
        where.push(
          "lower(x.status) ~ '^(pending|processing|queued|initiated|unsettled|on-hold|unconfirmed|awaiting|in_progress)(-api)?$'",
        );
      else if (status === 'returns') where.push('f.refund_ref is not null');
      else if (status === 'successful')
        where.push("lower(x.status) ~ '^(success|successful|completed|paid)(-api)?$'");
      else if (status !== 'all') add("replace(lower(x.status),'-api','')=?", status);
      if (req.query.service) add('x.service=?', String(req.query.service).slice(0, 64).toLowerCase());
      if (req.query.provider)
        add('(j.provider=? or lower(x.vendor)=lower(?))', String(req.query.provider).slice(0, 60));
      const { rows } = await pool.query(
        `select x.held,x.settlement,x.chain,x.source,x.origin_id,x.uid,x.client_ref,x.alt,x.vendor,x.service,x.status,x.amount,x.created_at,j.provider,j.ref,j.state,j.reason,j.checked,j.due,j.tries,f.refund_ref from (${s.src.web} union all ${s.src.api}) x left join ia_settle.jobs j using(source,origin_id) left join ia_settle.returns f using(source,origin_id) ${where.length ? 'where ' + where.join(' and ') : ''} order by x.created_at desc nulls last,x.source,x.origin_id desc limit 31 offset ${(page - 1) * 30}`,
        vals,
      );
      const stats = await s.one(
        pool,
        `select count(*) filter(where state in ('queued','waiting','checking')) queued,
         coalesce(sum(tries),0) attempts,count(*) filter(where state='complete') settled,
         count(*) filter(where state='refunded') refunded,count(*) filter(where state in ('review','observed')) review,
         (select coalesce(sum(amount),0)::text from ia_settle.returns) returned from ia_settle.jobs`,
      );
      const policy = require('./policy'),
        profiles = require('./services').routes;
      const scopes = (id) =>
        [
          ...(['fast', '247'].includes(id) ? ['budget'] : []),
          ...Object.keys(profiles).filter((k) => profiles[k].includes(id)),
        ].filter((k) => policy.enabled(id, k));
      const finance = require('./finance');
      const controls = (
        await pool.query('select * from ia_settle.controls where name<>$1', [finance.key])
      ).rows;
      const money = await finance.describe(pool, s.active());
      const armed = (id) =>
        finance.pinned() ? money.workers.some((w) => w.id === id && w.live) : policy.refunds(id);
      await s.audit(pool, null, 'list', { page, status: status.slice(0, 25) }, actor);
      return {
        money,
        configuration: settings.state(controls),
        active: s.active(),
        pilot: s.pilot(),
        stats,
        lifecycle: require('./lifecycle').summary(),
        refunds: Object.keys(p.registry).some(
          (id) => scopes(id).length && armed(id) && controls.some((c) => c.name === id && c.enabled),
        ),
        page,
        more: rows.length > 30,
        orders: rows.slice(0, 30).map((x) => ({
          ...x,
          ...s.identity(x),
          alt: undefined,
          chain: undefined,
          settlement: undefined,
        })),
        controls,
        providers: Object.values(p.registry).map(({ id, label, mode, method, services, native }) => ({
          id,
          label,
          scopes: scopes(id),
          refunds: !!scopes(id).length && armed(id),
          mode,
          method,
          services,
          native,
        })),
      };
    }),
  );
  r.post(
    '/finance',
    wrap((req, actor) =>
      s.tx(pool, (c) => require('./finance').change(c, req.body, check, s.audit, actor)),
    ),
  );
  r.post(
    '/settings',
    wrap((req, actor) => {
      const { action, confirmed } = req.body || {};
      check(
        confirmed === true && ['enable', 'pause'].includes(action) && Object.keys(req.body).length === 2,
      );
      return s.tx(pool, (c) => settings.configure(c, action, check, s.audit, actor));
    }),
  );
  r.post(
    '/worker',
    wrap((req, actor) =>
      s.tx(pool, async (c) => {
        await settings.lock(c);
        const { id, enabled } = req.body;
        check(
          s.active() &&
            typeof enabled === 'boolean' &&
            Object.hasOwn(p.registry, id) &&
            (p.registry[id].parse || p.registry[id].native),
        );
        const x = await s.one(
          c,
          `update ia_settle.controls set enabled=$2 where name=$1 and enabled<>$2 returning *`,
          [id, enabled],
        );
        check(x, 'Refresh worker state.');
        if (!enabled) await require('./finance').revoke(c, id, s.audit, actor);
        await s.audit(c, null, enabled ? 'enabled' : 'paused', { id }, actor);
        return { success: true };
      }),
    ),
  );
  r.get(
    '/activity',
    wrap(async (req, actor) => ({
      events: (
        await pool.query(
          "select at,actor,action,details from ia_settle.events where source is null and action<>'list' order by seq desc limit 60",
        )
      ).rows,
    })),
  );
  for (const method of ['get', 'post'])
    r[method](
      '/:source/:origin_id',
      wrap((req, actor) =>
        s.tx(pool, async (c) => {
          const { source, origin_id } = req.params;
          check(['web', 'api'].includes(source) && /^\d{1,18}$/.test(origin_id));
          const id = { source, origin_id },
            x = await s.get(c, id);
          check(x, 'Order missing');
          const route = s.identity(x);
          let j = await s.one(
            c,
            'select * from ia_settle.jobs where source=$1 and origin_id=$2 for update',
            [source, origin_id],
          );
          const enabled =
            !/_api_(credit|debit)$/.test(x.service) &&
            s.active() &&
            !!(await s.one(c, 'select enabled from ia_settle.controls where name=$1', [route.provider]))
              ?.enabled;
          const can =
            !x.held &&
            enabled &&
            p.registry[route.provider]?.parse &&
            p.registry[route.provider].services.includes(x.service) &&
            p.validRef(route.ref) &&
            !['complete', 'refunded', 'checking', 'queued', 'waiting'].includes(j?.state) &&
            (!j || require('./settle').agrees(j, x));
          if (method === 'get') {
            await s.audit(c, id, 'inspected', {}, actor);
            const events = (
              await c.query(
                'select at,actor,action,details from ia_settle.events where source=$1 and origin_id=$2 order by seq desc limit 100',
                [source, origin_id],
              )
            ).rows;
            const refund = await s.one(
              c,
              'select at,amount,refund_ref from ia_settle.returns where source=$1 and origin_id=$2',
              [source, origin_id],
            );
            return {
              evidence: x.held ? await related(c, x) : undefined,
              held: x.held,
              order: {
                source,
                origin_id,
                uid: x.uid,
                client_ref: x.client_ref,
                vendor: x.vendor,
                service: x.service,
                status: x.status,
                amount: x.amount,
                ...route,
              },
              state: j?.state,
              reason: j?.reason,
              attempts: j?.tries,
              checked: j?.checked,
              due: j?.due,
              receipt: j?.receipt,
              owned: !!j?.bound,
              refund,
              events,
              lookup: !!can,
              retry: !!can && s.open(x.status),
            };
          }
          const { action, reason } = req.body;
          check(
            ['lookup', 'retry', 'review'].includes(action) &&
              typeof reason === 'string' &&
              reason.trim().length >= 6 &&
              reason.length <= 180,
            'Supply a short review reason.',
          );
          if (!j) {
            await s.discover(c, x, true);
            j = await s.one(
              c,
              'select * from ia_settle.jobs where source=$1 and origin_id=$2 for update',
              [source, origin_id],
            );
          }
          if (action !== 'review') {
            check(
              can &&
                !['checking', 'queued', 'waiting', 'complete', 'refunded'].includes(j.state) &&
                (action === 'lookup' || s.open(x.status)),
              'Not eligible for this operation.',
            );
            const queued = await s.one(
              c,
              `update ia_settle.jobs set state='queued',due=greatest(now(),checked+interval '3 minutes',created_at+interval '3 minutes'),reason='owner_request',inspect_only=$3,first_failure=null,absence_count=0,absence_first=null,absence_last=null,absence_version=null where source=$1 and origin_id=$2 and (tries<12 or $3) returning *`,
              [source, origin_id, action === 'lookup'],
            );
            check(queued, 'Retry limit reached. Use inspection only.');
          }
          await s.audit(c, id, 'owner_' + action, { reason: reason.trim() }, actor);
          return { success: true };
        }),
      ),
    );
  return r;
};

// Candidates only. Do not interpret status or a matching amount as proof of a wallet posting.
async function related(c, x) {
  const q = await c.query(
    `select b.created_at,b.type,b.status,
 case when b.balance_after is null or b.balance_before is null then 'unknown'
      when b.balance_after>b.balance_before then 'increase' when b.balance_after<b.balance_before then 'decrease' else 'unchanged' end direction,
 (b.balance_after-b.balance_before=a.balance_before-a.balance_after and b.balance_after>b.balance_before) equal_opposite,
 b.ia_settle_id=a.ia_settle_id original
 from public.transactions a join public.transactions b on b.uid=a.uid and
 (b.ia_settle_id=a.ia_settle_id or b.request_id=nullif(a.request_id,'') or b.transaction_ref=nullif(a.request_id,'') or b.request_id=nullif(a.transaction_ref,'') or b.transaction_ref=nullif(a.transaction_ref,''))
 where a.ia_settle_id=$1 and a.uid=$2 and a.request_id=$3 order by original desc,b.created_at desc nulls last,b.ia_settle_id desc limit 12`,
    [x.origin_id, x.uid, x.client_ref],
  );
  return { rows: q.rows.slice(0, 11), more: q.rowCount > 11 };
}
