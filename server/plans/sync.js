'use strict';
const { rows, one, revision, bump, event, backup, fingerprint, reason } = require('./store'),
  { check } = require('./pricing'),
  { client, providers, networks } = require('./adapters');
const { isDeepStrictEqual: same } = require('node:util');
const key = (p) => p.network + ':' + p.code;
const shape = (p) => [
  p.category,
  p.volume,
  p.validity,
  ...['sim', 'wallet', 'device', 'description'].map((k) => p.metadata[k]),
];
async function apply(c, actor, why, p, list, stats) {
  const existing = await rows(c, 'select * from cafe_ops.dp_sources where provider=$1', [p.id]),
    before = new Map(existing.map((r) => [key(r), r]));
  const legacy = await rows(
    c,
    'select id,network_id as network,data_plan::text as code,name,validity,data_type,provider,user_price,api_user_price from public.api247_data_plans where provider=$1',
    [p.alias],
  );
  const groups = new Map();
  for (const l of legacy) {
    const k = key(l);
    groups.set(k, [...(groups.get(k) || []), l]);
  }
  const received = new Set(list.map(key));
  if (
    p.id === '2fast' &&
    process.env.TWOFAST_9MOBILE !== 'true' &&
    !list.some((x) => x.network === 3) &&
    existing.some((x) => x.network === 3 && !x.missing)
  )
    throw require('./adapters').failure('review_fourth_network');
  const changed =
    list.some((n) => {
      const old = before.get(key(n));
      return !old || old.missing || !same(n.metadata, old.metadata);
    }) || existing.some((o) => !o.missing && !received.has(key(o)));
  if (changed && !stats.snapshot)
    stats.snapshot = (await backup(c, actor, 'Before ' + p.id + ' import · ' + why)).seq;
  for (const n of list) {
    const k = key(n),
      o = before.get(k);
    before.delete(k);
    if (!o) {
      const { sid } = await one(
        c,
        `insert into cafe_ops.dp_sources(provider,network,code,category,volume,validity,quote,telecom,available,metadata) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning sid`,
        [
          p.id,
          n.network,
          n.code,
          n.category,
          n.volume,
          n.validity,
          n.quote,
          n.telecom,
          n.available,
          n.metadata,
        ],
      );
      // Preserve an unambiguous historic ID, never infer equivalence by volume or publish imported settings.
      const matches = groups.get(k) || [],
        l = matches.length === 1 ? matches[0] : null;
      const name = `${networks[n.network]} ${n.volume} · ${n.category}`;
      const valid = (v) => (Number(v) > 0 && Number(v) <= 200000 ? Math.round(Number(v) * 100) : null);
      const row = l
        ? await one(
            c,
            `insert into cafe_ops.dp_catalogue(id,name,notes,web,api,manual_web,manual_api) values($1,$2,$3,$4,$5,$4::int is not null,$5::int is not null) returning id`,
            [
              l.id,
              name,
              `Legacy: ${l.name} / ${l.data_type} / ${l.validity}. Confirm characteristics before approval.`,
              valid(l.user_price),
              valid(l.api_user_price),
            ],
          )
        : await one(c, `insert into cafe_ops.dp_catalogue(name,description) values($1,$2) returning id`, [
            name,
            n.metadata.description || '',
          ]);
      await c.query('insert into cafe_ops.dp_routes values($1,$2)', [row.id, sid]);
      stats.new++;
      await event(c, 'new', actor, why, p.id, row.id, {
        code: n.code,
        legacy: !!l,
        ambiguous: matches.length > 1,
      });
      continue;
    }
    if (!o.missing && same(n.metadata, o.metadata)) {
      stats.unchanged++;
      continue;
    }
    stats.updated++;
    const changedPrice = o.quote !== n.quote || o.telecom !== n.telecom,
      struct = !same(shape(o), shape(n)),
      reset = struct || changedPrice || o.missing || !n.available;
    const routes = await rows(c, 'select * from cafe_ops.dp_plans where sid=$1', [o.sid]);
    await c.query(
      `update cafe_ops.dp_sources set category=$2,volume=$3,validity=$4,quote=$5,telecom=$6,available=$7,metadata=$8,missing=false,seen=now(),increased=case when $9 then $5>quote or coalesce($6>telecom,false) else increased end,basis=case when $10 then null else basis end,actual=case when $10 then null else actual end,verified_at=case when $10 then null else verified_at end,evidence=case when $10 then null else evidence end where sid=$1`,
      [
        o.sid,
        n.category,
        n.volume,
        n.validity,
        n.quote,
        n.telecom,
        n.available,
        n.metadata,
        changedPrice,
        reset,
      ],
    );
    if (reset)
      await c.query(
        `update cafe_ops.dp_catalogue set approved=false,active=false,loss_reason=null,updated=now() where id in(select id from cafe_ops.dp_routes where sid=$1)`,
        [o.sid],
      );
    if (changedPrice) stats.price_changes++;
    for (const r of routes) {
      const delta = n.quote - o.quote,
        pct = Math.round((delta * 10000) / o.quote),
        candidate = r.basis === 'quote' ? n.quote : r.basis === 'telecom' ? n.telecom : null;
      const details = {
        code: n.code,
        old: o.quote,
        new: n.quote,
        old_telecom: o.telecom,
        new_telecom: n.telecom,
        telecom_delta: o.telecom != null && n.telecom != null ? n.telecom - o.telecom : null,
        telecom_pct:
          o.telecom && n.telecom != null
            ? Math.round(((n.telecom - o.telecom) * 10000) / o.telecom) / 100
            : null,
        difference: delta,
        percent: pct / 100,
        before_net: r.net,
        before_api_net: r.api_net,
        projected_api_net: r.api && candidate ? r.api - r.fees - candidate : null,
        projected_net: r.web && candidate ? r.web - r.fees - candidate : null,
        requires_review: reset,
      };
      await event(c, changedPrice ? 'price' : 'source', actor, why, p.id, r.id, details);
      if (reset)
        await event(
          c,
          'alert',
          actor,
          !n.available
            ? 'Unavailable'
            : struct
              ? 'Characteristics changed'
              : (delta > 0 && pct >= p.settings.rise) ||
                  (details.telecom_delta > 0 && details.telecom_pct * 100 >= p.settings.rise)
                ? 'Critical price increase'
                : 'Review required',
          p.id,
          r.id,
          details,
        );
    }
  }
  for (const o of before.values()) {
    if (o.missing) continue;
    stats.missing++;
    await c.query(
      'update cafe_ops.dp_sources set missing=true,available=false,basis=null,verified_at=null where sid=$1',
      [o.sid],
    );
    await c.query(
      `update cafe_ops.dp_catalogue set approved=false,active=false,loss_reason=null,updated=now() where id in(select id from cafe_ops.dp_routes where sid=$1)`,
      [o.sid],
    );
    await event(c, 'alert', actor, 'Missing from catalogue', p.id, null, {
      code: o.code,
      network: o.network,
    });
  }
  await c.query('update cafe_ops.dp_sources set seen=now() where provider=$1 and not missing', [p.id]);
}
async function sync(pool, { id, actor, why, test = false, scheduled = false }, io) {
  check(providers.has(id));
  reason(why);
  const lease = require('node:crypto').randomUUID(),
    c = await pool.connect();
  let inTx = false,
    held = false,
    started = false,
    api;
  const stats = {
    test,
    fetched: 0,
    new: 0,
    updated: 0,
    unchanged: 0,
    missing: 0,
    price_changes: 0,
    failed: 0,
  };
  try {
    held = !!(await one(
      c,
      `update cafe_ops.dp_providers set lease=$2,lease_until=now()+interval '5 minutes' where id=$1 and (lease_until is null or lease_until<now()) returning id`,
      [id, lease],
    ));
    check(held, 'Sync already running.', 409);
    const p = await one(
      c,
      `select *,next_run is null or next_run<=now() due from cafe_ops.dp_providers where id=$1`,
      [id],
    );
    check(p, 'Unknown provider');
    if (scheduled && (!p.due || !p.settings.minutes)) return;
    await c.query('update cafe_ops.dp_providers set attempt=now() where id=$1', [id]);
    started = true;
    const resolved = require('./adapters').resolveSettings(id, p.settings);
    const includeFourth =
      id === '2fast' &&
      !!(await one(
        c,
        `select 1 from cafe_ops.dp_sources where provider='2fast' and network=3 and not missing limit 1`,
      ));
    api = client(id, includeFourth ? { ...resolved, includeFourth } : resolved, io);
    const list = await api.catalogue();
    stats.fetched = list.length;
    stats.networks = Object.fromEntries(
      Object.entries(networks).map(([n, label]) => [
        label,
        list.filter((x) => x.network === Number(n)).length,
      ]),
    );
    stats.requests = api.count;
    await c.query('begin');
    inTx = true;
    await revision(c, 'for update');
    const current = await one(c, 'select * from cafe_ops.dp_providers where id=$1 for update', [id]);
    check(lease === current.lease && same(p.settings, current.settings), 'Settings changed during sync', 409);
    if (!test) {
      if (!same(resolved, p.settings)) {
        check(!p.verified && !p.settings.enabled, 'Review provider settings first.', 409);
        await c.query('update cafe_ops.dp_providers set settings=$2 where id=$1', [id, resolved]);
        p.settings = resolved;
        await event(c, 'settings', actor, 'First import: original 247API route and Token authentication', id);
      }
      const rotation = p.verified && p.verified !== fingerprint(id, p.settings);
      if (rotation) {
        stats.snapshot = (await backup(c, actor, 'Before credential rotation · ' + id)).seq;
        await c.query(
          'update cafe_ops.dp_catalogue set active=false,approved=false,loss_reason=null,updated=now() where id in(select id from cafe_ops.dp_plans where provider=$1)',
          [id],
        );
        await c.query(
          'update cafe_ops.dp_sources set basis=null,actual=null,verified_at=null,evidence=null where provider=$1',
          [id],
        );
        await event(c, 'alert', actor, 'Credentials changed · verify costs again', id);
      }
      await apply(c, actor, why, p, list, stats);
      await c.query(
        `update cafe_ops.dp_providers set auth_hold=false,verified=$2,success=now(),last_count=$3,next_run=now()+make_interval(mins=>$4) where id=$1`,
        [id, fingerprint(id, p.settings), list.length, p.settings.minutes],
      );
      await bump(c);
    }
    await c.query('update cafe_ops.dp_providers set http=200,error=null where id=$1', [id]);
    await event(c, test ? 'test' : 'sync', actor, why, id, null, stats);
    await c.query('commit');
    inTx = false;
    return { ...stats, ok: true, http: 200 };
  } catch (e) {
    if (inTx) {
      await c.query('rollback');
      inTx = false;
    }
    if (!started) throw e;
    const error =
      e.issue ||
      (e.publicStatus
        ? 'settings_changed'
        : {
            42501: 'database_permission',
            23505: 'catalogue_id_conflict',
            '42P01': 'missing_table',
            42703: 'missing_column',
            57014: 'database_timeout',
          }[e.code] || 'import_rolled_back');
    const failed = {
      test,
      ok: false,
      error,
      http: e.http || null,
      failed: e.failed || 1,
      fetched: stats.fetched,
      requests: api?.count || 0,
    };
    await c.query('begin');
    inTx = true;
    const authHold = ['authentication_rejected', 'key_missing', 'redirect_refused'].includes(error);
    if (authHold) await revision(c, 'for update');
    await c.query(
      `update cafe_ops.dp_providers set auth_hold=auth_hold or $6,error=$2,http=$3,next_run=case when $4 then next_run else now()+make_interval(mins=>greatest(15,(settings->>'minutes')::int)) end where id=$1 and lease=$5`,
      [id, error, failed.http, test, lease, authHold],
    );
    await event(c, test ? 'test' : 'sync', actor, why, id, null, failed);
    await event(c, 'alert', actor, error, id, null, failed);
    if (authHold) await bump(c);
    await c.query('commit');
    inTx = false;
    if (!e.issue && !e.publicStatus) console.warn('Catalogue rollback', e.code || e.name);
    return failed;
  } finally {
    let destroy = false;
    if (inTx)
      try {
        await c.query('rollback');
      } catch {
        destroy = true;
      }
    if (held)
      try {
        await c.query(
          'update cafe_ops.dp_providers set lease=null,lease_until=null where id=$1 and lease=$2',
          [id, lease],
        );
      } catch {
        destroy = true;
      }
    c.release(destroy);
  }
}
module.exports = { sync, apply };
