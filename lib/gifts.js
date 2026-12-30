const catalogue = require('../server/plans/orders');
('use strict');
const { atomic } = require('./settle'),
  rates = require('./rates'),
  registry = require('../API/utils/provider_registry'),
  outcome = require('./dataOutcome'),
  { randomInt, randomBytes } = require('crypto');
const id = () => randomBytes(16).toString('hex');
const check = (ok, msg, status = 400) => {
  if (!ok) throw Object.assign(Error(msg), { http: status });
};
const enabled = () =>
  process.env.GIVEAWAYS_ENABLED === 'true' &&
  (process.env.NODE_ENV !== 'production' ||
    (process.env.CHECKOUT_ENABLED === 'true' &&
      process.env.FULFILL_UPSTREAM === 'true' &&
      process.env.JOBS_ENABLED === 'true'));
async function catalog(c) {
  if (!enabled()) return [];
  const { rows } = await c.query('select service from cafe_ops.switches where enabled');
  const active = (k) => rows.some((x) => x.service === k);
  const list = [],
    provider =
      (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').trim().toLowerCase() === 'amaksub'
        ? 'amaksub'
        : '247';
  if (
    active('airtime') &&
    (provider === '247' ? process.env.A247_API_KEY?.trim() : require('./twofast').key())
  ) {
    const rate = await rates.get(c, 'airtime.web.' + provider);
    if (rate < 100)
      for (const network of ['mtn', 'glo', 'airtel', '9mobile'])
        list.push({
          key: network,
          label: network.toUpperCase() + ' airtime',
          network,
          provider,
          rate,
          kind: 'airtime',
        });
  }
  if (active('data'))
    for (const p of (
      await c.query(
        `select id,network_id,network_name,data_plan,name,validity,user_price,provider${catalogue.extra()} from ${catalogue.relation()} t where active and user_price>0 order by network_id,user_price`,
      )
    ).rows) {
      if (
        ![1, 2, 3, 4].includes(Number(p.network_id)) ||
        !catalogue.valid(p) ||
        !p.data_plan ||
        !registry.isProviderConfigured(p.provider) ||
        !registry.getProvider(p.provider) ||
        !p.network_name ||
        !registry.mapNetwork(p.provider, Number(p.network_id))
      )
        continue;
      list.push({
        key: 'plan-' + p.id,
        label: [p.network_name, p.name, p.validity].filter(Boolean).join(' · '),
        kind: 'data',
        network: Number(p.network_id),
        plan: p.data_plan,
        provider: p.provider,
        price: Math.round(Number(p.user_price) * 100),
      });
    }
  return list;
}
async function money(c, uid, kobo, ref, type) {
  const amount = (kobo / 100).toFixed(2);
  const r = await c.query(
    `update users set balance=balance+$2::numeric where uid=$1 and balance+$2::numeric>=0 returning balance,balance-$2::numeric as before`,
    [uid, amount],
  );
  check(r.rowCount, 'Insufficient balance');
  await c.query(
    `insert into transactions(uid,request_id,type,status,amount,balance_before,balance_after,transaction_ref) values($1,$2,$3,'success',$4,$5,$6,$2)`,
    [uid, ref, type, Math.abs(kobo) / 100, r.rows[0].before, r.rows[0].balance],
  );
}
async function create(pool, uid, b) {
  return atomic(pool, async (c) => {
    const { key, face, slots, mode, nonce, pin, ends, unit } = b;
    check(/^[\da-f-]{32,40}$/i.test(nonce), 'Invalid request');
    const u = (await c.query('select pin,is_locked from users where uid=$1 for update', [uid])).rows[0];
    check(
      u?.pin &&
        !u.is_locked &&
        typeof pin === 'string' &&
        /^\d{4}$/.test(pin) &&
        (await require('bcrypt').compare(pin, u.pin)),
      'Check your wallet PIN.',
      403,
    );
    const prev = (await c.query('select code from cafe_ops.gifts where uid=$1 and nonce=$2', [uid, nonce]))
      .rows[0];
    if (prev) return prev;
    await c.query("select pg_advisory_xact_lock_shared(hashtext('owner-business'))");
    const cfg = await require('../server/owner').profile(c);
    check(cfg.hosting, 'New giveaways are paused. Existing giveaways are not cancelled.', 409);
    check(
      slots <= cfg.slots && unit * slots <= cfg.budget * 100,
      `Limit: ${cfg.slots} winners and ₦${cfg.budget} per giveaway.`,
    );
    const item = (await catalog(c)).find((p) => p.key === key);
    check(item, 'Product unavailable. Refresh to see available products.');
    if (item.kind === 'data') check(b.label === item.label, 'Plan changed. Refresh before confirming.', 409);
    if (item.kind === 'airtime') {
      check(Number.isInteger(face) && face >= 50 && face <= 50000, 'Choose ₦50 to ₦50,000.');
      item.face = face;
      item.label += ' · ₦' + face;
      item.price = face * 100 - rates.discount(face * 100, item.rate);
    }
    check(item.price === unit && unit > 0, 'Price changed. Refresh before confirming.', 409);
    check(
      Number.isInteger(slots) && slots >= 1 && slots <= 100 && unit * slots <= 100000000,
      'Up to 100 winners and ₦1,000,000 per giveaway.',
    );
    const duration = Date.parse(ends) - Date.now();
    check(
      ['instant', 'draw'].includes(mode) && duration >= 60000 && duration <= 30 * 86400000,
      'Choose a closing time between 1 minute and 30 days from now.',
    );
    const code = randomBytes(7).toString('hex').toUpperCase();
    await c.query(
      'insert into cafe_ops.gifts(code,uid,nonce,mode,item,slots,unit,ends) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [code, uid, nonce, mode, item, slots, unit, ends],
    );
    await money(c, uid, -unit * slots, 'GIFT-' + code, 'giveaway_reserve');
    return { code };
  });
}
const summary = `select g.code,g.mode,g.slots,g.ends,g.closed or g.ends<=now() as closed,g.item->>'label' label,count(e.id)::int as joined,count(*) filter(where state='delivered')::int delivered`;
const tables = ' from cafe_ops.gifts g left join cafe_ops.entries e on g.code=e.code ';
async function join(pool, code, raw, participant = null) {
  const phone = String(raw || '')
    .replace(/[\s-]/g, '')
    .replace(/^\+?234/, '0');
  check(/^0[789][01]\d{8}$/.test(phone), 'Enter a Nigerian mobile number.');
  return atomic(pool, async (c) => {
    const g = (await c.query('select * from cafe_ops.gifts where code=$1 for update', [code])).rows[0];
    check(g, 'Check the code.', 404);
    if (participant) {
      check(String(participant) !== String(g.uid), 'Hosts cannot enter their own giveaway.', 409);
      check(
        (await c.query('select 1 from users where uid=$1 and is_locked is not true', [participant]))
          .rowCount === 1,
        'Sign in again.',
        403,
      );
    }
    check(enabled() && !g.closed && Date.parse(g.ends) > Date.now(), 'Entries closed.', 409);
    check(
      (await c.query('select enabled from cafe_ops.switches where service=$1', [g.item.kind])).rows[0]
        ?.enabled,
      'This service is paused.',
      503,
    );
    const state = g.mode === 'instant' ? 'queued' : 'entered',
      receipt = id();
    const r = await c.query(
      'insert into cafe_ops.entries(id,code,phone,state,participant_uid) values($1,$2,$3,$4,$5) on conflict do nothing',
      [receipt, code, phone, state, participant],
    );
    check(r.rowCount, 'This account or number has already entered.', 409);
    const n = (await c.query('select count(*)::int n from cafe_ops.entries where code=$1', [code])).rows[0].n;
    check(n <= 10000, 'Entry limit reached.');
    if (state === 'queued' && n >= g.slots) {
      await c.query('update cafe_ops.gifts set closed=true where code=$1', [code]);
      await release(c, g);
    }
    return { receipt, state };
  });
}
async function close(pool) {
  return atomic(pool, async (c) => {
    const g = (
      await c.query(
        'select * from cafe_ops.gifts where not closed and ends<=now() order by ends limit 1 for update skip locked',
      )
    ).rows[0];
    if (!g) return false;
    if (g.mode === 'draw') {
      const ids = (
        await c.query("select id from cafe_ops.entries where code=$1 and state='entered'", [g.code])
      ).rows.map((e) => e.id);
      for (let i = 0; i < Math.min(ids.length, g.slots); i++) {
        const j = randomInt(i, ids.length);
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      await c.query(
        "update cafe_ops.entries set state=case when id=any($2::text[]) then 'queued' else 'missed' end,updated_at=now() where code=$1",
        [g.code, ids.slice(0, g.slots)],
      );
    }
    await c.query('update cafe_ops.gifts set closed=true where code=$1', [g.code]);
    await release(c, g);
    return true;
  });
}
async function release(c, g) {
  const n = (
    await c.query(
      "select count(*)::int n from cafe_ops.entries where code=$1 and state not in ('missed','failed')",
      [g.code],
    )
  ).rows[0].n;
  const returned = g.slots - n;
  if (returned <= g.returned) return;
  await money(c, g.uid, (returned - g.returned) * g.unit, `BACK-${g.code}-${returned}`, 'giveaway_return');
  await c.query('update cafe_ops.gifts set returned=$2 where code=$1', [g.code, returned]);
}
async function resolve(pool, receipt, state, evidence, onReview) {
  return atomic(pool, async (c) => {
    check(['delivered', 'failed'].includes(state) && evidence, 'Evidence required');
    const g = (
      await c.query(
        'select g.* from cafe_ops.gifts g join cafe_ops.entries e using(code) where e.id=$1 for update of g',
        [receipt],
      )
    ).rows[0];
    const result = await c.query(
      "update cafe_ops.entries set state=$2,evidence=$3,updated_at=now() where id=$1 and state='checking' and (not $4::boolean or updated_at<now()-interval '10 minutes')",
      [receipt, state, evidence, !!onReview],
    );
    if (!result.rowCount) return false;
    if (onReview) await onReview(c, g);
    if (g.closed) await release(c, g);
    return true;
  });
}
async function deliver(e) {
  const p = e.item,
    request_id = 'G' + e.id;
  if (p.kind === 'data')
    return outcome(
      await registry.getProvider(p.provider).buyData({
        network: registry.mapNetwork(p.provider, p.network),
        phone: e.phone,
        data_plan: p.plan,
        request_id,
        bypass: false,
      }),
      200,
    );
  const result = await require('../routes/airtime').sendGift(
    p.provider,
    request_id,
    e.phone,
    p.network,
    p.face,
  );
  return outcome(result.raw, 200);
}
async function dispatch(pool, send = deliver) {
  const e = await atomic(pool, async (c) => {
    const row = (
      await c.query(
        `select e.*,g.item from cafe_ops.entries e join cafe_ops.gifts g using(code) where state='queued' and g.ends >= now()-interval '24 hours' order by updated_at limit 1 for update of e skip locked`,
      )
    ).rows[0];
    if (!row) return;
    const p = row.item,
      live = (await catalog(c)).find((x) => x.key === p.key);
    if (
      !live ||
      live.provider !== p.provider ||
      live.plan !== p.plan ||
      live.network !== p.network ||
      (p.kind === 'data' && (p.label !== live.label || p.price !== live.price))
    ) {
      await c.query('update cafe_ops.entries set updated_at=now() where id=$1', [row.id]);
      return;
    }
    await c.query(
      "update cafe_ops.entries set state='checking',updated_at=now(),air_due=case when $2 then now()+interval '2 minutes' end where id=$1",
      [row.id, p.kind === 'airtime'],
    );
    if (p.kind === 'data' && catalogue.enabled() && p.provider !== 'VTU 4')
      row.managed = await catalogue.reserve(c, {
        id: Number(p.key.slice(5)),
        channel: 'gift',
        uid: 'giveaway',
        request: row.id,
        reference: catalogue.ref(),
        amount: p.price,
        provider: p.provider,
        code: p.plan,
        network: p.network,
        phone: row.phone,
      });
    return row;
  });
  if (!e) return false;
  let timer;
  try {
    if (e.managed) {
      await catalogue.finish(
        pool,
        { snapshot: e.managed, channel: 'gift', request: e.id },
        await catalogue.send(e.managed),
      );
      return true;
    }
    const result = await Promise.race([
      send(e),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 35000);
      }),
    ]);
    if (['SUCCESS', 'FAILED'].includes(result))
      await resolve(pool, e.id, result === 'SUCCESS' ? 'delivered' : 'failed', 'Provider: ' + result);
  } catch {
    console.warn('Giveaway awaiting verification', e.id.slice(-6));
  } finally {
    clearTimeout(timer);
  }
  return true;
}
// A queue item cannot have been sent: dispatch commits 'checking' before provider I/O.
// Only cancel expired, never-dispatched items. The state predicate races safely against dispatch.
async function expireQueue(pool) {
  return atomic(pool, async (c) => {
    const { rows } = await c.query(
      `select * from cafe_ops.gifts g where closed and ends<now()-interval '24 hours' and exists(select 1 from cafe_ops.entries e where e.code=g.code and e.state='queued') order by ends limit 1 for update skip locked`,
    );
    if (!rows.length) return false;
    await c.query(
      `update cafe_ops.entries set state='failed',evidence='Expired before dispatch',updated_at=now() where code=$1 and state='queued'`,
      [rows[0].code],
    );
    await release(c, rows[0]);
    return true;
  });
}
// Only receipts scheduled at dispatch are eligible. A missing lookup never releases a prize.
async function checkAir(pool, query = require('./airDelivery').contact) {
  const entry = (
    await pool.query(
      `with due as (select id from cafe_ops.entries where state='checking' and air_due<=now() and air_checks<12 order by air_due limit 1 for update skip locked) update cafe_ops.entries e set air_checks=air_checks+1,air_due=now()+make_interval(mins=>2*(air_checks+1)) from due,cafe_ops.gifts g where e.id=due.id and g.code=e.code returning e.id,e.phone,g.item`,
    )
  ).rows[0];
  if (!entry || entry.item.kind !== 'airtime') return;
  const p = entry.item;
  const result = await query(
    {
      reference: 'G' + entry.id,
      phone: entry.phone,
      network: p.network,
      amount: p.face,
      provider: p.provider === 'amaksub' ? 'VTU 3' : 'VTU 2',
    },
    true,
  );
  if (result === 'success') await resolve(pool, entry.id, 'delivered', 'Confirmed by history');
}
async function airEvent(pool, d) {
  const receipt = d['request-id'].slice(1);
  const e = (
    await pool.query(
      `select e.phone,g.item from cafe_ops.entries e join cafe_ops.gifts g using(code) where e.id=$1 and e.state='checking' and e.air_due is not null`,
      [receipt],
    )
  ).rows[0];
  if (
    e?.item?.kind !== 'airtime' ||
    e.item.provider !== 'amaksub' ||
    String(d.network).toLowerCase() !== e.item.network ||
    String(d.phone_number).replace(/^\+?234/, '0') !== e.phone ||
    Number(d.amount) !== e.item.face ||
    (d.volume != null && Number(d.volume) !== e.item.face)
  )
    return;
  if (d.event === 'transaction.success' && d.status === 'success')
    await resolve(pool, receipt, 'delivered', 'Signed confirmation');
  if (d.event === 'transaction.failed' && d.status === 'fail')
    await resolve(pool, receipt, 'failed', 'Signed failure');
}
async function tick(pool) {
  for (let i = 0; i < 20 && (await expireQueue(pool)); i++);
  await pool.query('delete from cafe_ops.qr_images where expires<=now()');
  // Retain the receipt but not the recipient after the support period.
  await pool.query(
    `update cafe_ops.entries e set phone='removed-'||e.id from cafe_ops.gifts g where e.code=g.code and g.closed and e.state in ('missed','failed','delivered') and e.updated_at<now()-interval '30 days' and e.phone like '0%'`,
  );
  for (let i = 0; i < 50 && (await close(pool)); i++);
  try {
    await checkAir(pool);
  } catch {
    console.warn('Giveaway history deferred');
  }
  if (enabled()) for (let i = 0; i < 30 && (await dispatch(pool)); i++);
}
module.exports = {
  checkAir,
  airEvent,
  catalog,
  create,
  join,
  close,
  resolve,
  dispatch,
  tick,
  summary,
  tables,
  check,
  id,
};
