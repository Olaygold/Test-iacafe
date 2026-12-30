'use strict';
const { randomUUID } = require('node:crypto'),
  { verified, revision, one, rows, event, bump } = require('./store'),
  { client, cash, networks } = require('./adapters'),
  { atomic } = require('../../lib/settle');
const enabled = () => !(process.env.NODE_ENV === 'test' && process.env.PLAN_TEST_LEGACY_FIXTURE === 'true');
// No production fallback to unmanaged VTU 2/3 when settings, migrations or credentials are missing.
function relation() {
  return enabled()
    ? `(select id,network as network_id,code as data_plan,name,web/100.0 user_price,api/100.0 api_user_price,(array['MTN','Glo','9mobile','Airtel'])[network] network_name,category data_type,validity,alias as provider,sellable as active,priority,provider as managed,verified,settings from cafe_ops.dp_plans union all select l.id,l.network_id,l.data_plan::text,l.name,l.user_price,l.api_user_price,l.network_name,l.data_type,l.validity,l.provider,l.active,0,null,null,null from public.api247_data_plans l where l.provider='VTU 4' and not exists(select 1 from cafe_ops.dp_catalogue d where d.id=l.id))`
    : 'api247_data_plans';
}
const extra = () => (enabled() ? ',managed,verified,settings,priority' : '');
const valid = (r) => !r.managed || verified({ ...r, provider: r.managed });
async function lookup(c, id, lock = false) {
  if (!enabled())
    return one(c, `select * from api247_data_plans where id=$1 and active${lock ? ' for share' : ''}`, [id]);
  if (lock) await revision(c, 'for share');
  const r = await one(c, `select * from ${relation()} x where id=$1 and active`, [id]);
  if (!r || !valid(r)) return null;
  if (!r.managed && lock)
    return one(c, `select * from api247_data_plans where id=$1 and active and provider='VTU 4' for share`, [
      id,
    ]);
  return r;
}
const ref = () => 'D' + randomUUID().replaceAll('-', '');
async function reserve(
  c,
  { id, channel, uid, request, reference, amount, provider, code, network, phone, bypass = false },
) {
  await revision(c, 'for share');
  const live = await one(c, "select enabled from cafe_ops.switches where service='data' for share");
  if (!live?.enabled || (process.env.NODE_ENV === 'production' && process.env.CHECKOUT_ENABLED !== 'true'))
    throw Object.assign(Error('Plan not found or inactive. Checkout held.'), { publicStatus: 409 });
  const p = await one(c, 'select * from cafe_ops.dp_plans where id=$1 and sellable', [id]);
  if (
    !p ||
    !verified(p) ||
    p.alias !== provider ||
    p.code !== String(code) ||
    p.network !== network ||
    p[channel === 'api' || channel === 'hub-api' ? 'api' : 'web'] !== amount
  )
    throw Object.assign(Error('Plan not found or inactive. Refresh plans.'), { publicStatus: 409 });
  if (
    channel === 'api' &&
    (await one(c, "select 1 from transactions where request_id=$1 and uid=$2 and type='data'", [
      request,
      uid,
    ]))
  )
    throw Object.assign(Error('Reference already used'), { publicStatus: 409 });
  const snapshot = {
    name: p.name,
    provider: p.provider,
    code: p.code,
    network: p.network,
    category: p.category,
    validity: p.validity,
    volume: p.volume,
    metadata: p.metadata,
    cost: p.cost,
    basis: p.basis,
    fees: p.fees,
    net: amount - p.cost - p.fees,
    loss_reason: p.loss_reason,
    phone,
    bypass,
    reference,
    auth: p.settings.auth,
  };
  await c.query(
    `insert into cafe_ops.dp_orders(reference,channel,request,uid,id,sid,amount,snapshot) values($1,$2,$3,$4,$5,$6,$7,$8)`,
    [reference, channel, request, uid, id, p.sid, amount, snapshot],
  );
  await c.query(`insert into cafe_ops.dp_checks(reference,state) values($1,'pending')`, [reference]);
  return snapshot;
}
function debit(d, before, after) {
  try {
    const diff = cash(d[before]) - cash(d[after]);
    return diff > 0 &&
      cash(d.amount) > 0 &&
      (diff === cash(d.amount) || diff === cash(d.amount) + cash(d.fee))
      ? diff
      : null;
  } catch {
    return null;
  }
}
function interpret(o, r, history) {
  const hold = { state: 'pending' };
  if (!r || r.success === false || (r.Status && r.Status !== 'successful') || r.status !== 'success')
    return hold;
  if (o.provider === '247api') {
    if (r['request-id'] !== o.reference || r.Status !== 'successful' || (r.service && r.service !== 'data'))
      return hold;
    return { state: 'delivered', actual: debit(r, 'old_balance', 'new_balance') };
  }
  if (o.provider !== '2fast') return hold;
  if (!history) return r.reference === o.reference ? { state: 'delivered' } : hold;
  const d = r.data;
  if (
    !d ||
    d.reference !== o.reference ||
    String(d.beneficiary).slice(-10) !== o.phone.slice(-10) ||
    String(d.network).toLowerCase() !== networks[o.network].toLowerCase() ||
    String(d.volume).toLowerCase() !== o.volume.toLowerCase() ||
    String(d.type).toLowerCase() !== o.category.toLowerCase()
  )
    return hold;
  if (d.status === 'Successful')
    return {
      state: 'delivered',
      actual: r.source === 'wallet_history' ? debit(d, 'balance_before', 'balance_after') : null,
    };

  return hold;
}
async function send(o, io) {
  try {
    const a = client(o.provider, o, io);
    const result = interpret(o, await a.purchase(o), false);
    if (result.state === 'delivered') {
      if (o.provider === '2fast') return history(o, io);
      return result;
    }
  } catch {}
  return history(o, io);
}
async function history(o, io) {
  try {
    return interpret(o, await client(o.provider, o, io).history(o.reference), true);
  } catch {
    return { state: 'pending' };
  }
}
async function record(pool, o, result, hub = false) {
  return atomic(pool, (c) => recordLocked(c, o, result, hub));
}
async function recordLocked(c, o, result, hub = false) {
  const t = await one(
    c,
    `update cafe_ops.dp_checks set state=$2,checked=now(),attempts=attempts+1,actual=coalesce($3,actual) where reference=$1 and (state='pending' or (state='delivered' and $2='delivered' and actual is null and $3::int is not null)) returning reference`,
    [o.reference, result.state, result.actual],
  );
  if (!t) return;
  if (hub && result.state !== 'pending') {
    const done = result.state === 'delivered';
    await require('../hub/automation').settle(
      c,
      o.reference,
      done ? 'successful' : 'refunded',
      done ? 'Delivered' : 'Signed failure. Wallet returned.',
    );
  }
  if (result.state !== 'pending')
    await event(c, 'settled', 'provider', result.state, o.provider, null, {
      reference: o.reference,
      actual: result.actual ?? null,
    });
  if (result.actual && result.actual !== o.cost) {
    await revision(c, 'for update');
    const order = await one(c, 'select * from cafe_ops.dp_orders where reference=$1', [o.reference]);
    await c.query('update cafe_ops.dp_sources set basis=null,verified_at=null where sid=$1', [order.sid]);
    await c.query(
      `update cafe_ops.dp_catalogue set active=false,approved=false,loss_reason=null,updated=now() where id in(select id from cafe_ops.dp_routes where sid=$1)`,
      [order.sid],
    );
    await event(c, 'alert', 'settlement', 'Wallet debit differs from approved cost', o.provider, order.id, {
      actual: result.actual,
      expected: o.cost,
      reference: o.reference,
    });
    await bump(c);
  }
}
async function finish(pool, r, result) {
  const o = r.snapshot;
  if (!['web', 'api', 'hub-api', 'hub-web', 'gift'].includes(r.channel)) throw Error('Unknown channel');
  if (!['delivered', 'refunded', 'pending'].includes(result?.state)) throw Error('Unknown provider outcome');
  if (result.state === 'pending') return record(pool, o, result);
  const done = result.state === 'delivered';
  if (r.channel.startsWith('hub-')) return record(pool, o, result, true);
  if (r.channel === 'api') {
    const api = require('../../API/controllers/_createOrder');
    const t = await one(pool, 'select status from api_transactions where uid=$1 and request_id=$2', [
      r.uid,
      r.request,
    ]);
    if (t?.status === 'processing-api') {
      if (done)
        await api.updateStatus(r.uid, r.request, 'completed-api', {}, (c) => recordLocked(c, o, result));
      else await api.refund(r.uid, r.request, 'verified_refund', {}, (c) => recordLocked(c, o, result));
    }
    const final = await one(pool, 'select status from api_transactions where uid=$1 and request_id=$2', [
      r.uid,
      r.request,
    ]);
    if (final?.status !== (done ? 'completed-api' : 'refunded-api')) return;
  } else if (r.channel === 'web') {
    const ok = await atomic(pool, async (c) => {
      const tx = await one(
        c,
        `select id,uid,status,amount,balance_before,balance_after from transactions where uid=$1 and request_id=$2 and type='data' for update`,
        [r.uid, r.request],
      );
      if (!tx || Number(tx.amount) !== r.amount / 100) return false;
      if (tx.status !== 'PROCESSING') return tx.status === (done ? 'SUCCESS' : 'REFUNDED');
      if (!done) await require('../../lib/settle').returnDebit(c, tx, tx.amount);
      await c.query(`update transactions set status=$2,message=$3,updated_at=now() where id=$1`, [
        tx.id,
        done ? 'SUCCESS' : 'REFUNDED',
        done ? 'Data delivered' : 'Verified refund credited',
      ]);
      await recordLocked(c, o, result);
      return true;
    });
    if (!ok) return;
    if (done)
      await require('../../lib/rewards')
        .record(pool, r.uid, r.request)
        .catch(() => {});
  } else if (r.channel === 'gift') {
    const expected = done ? 'delivered' : 'failed';
    await require('../../lib/gifts').resolve(pool, r.request, expected, 'Provider history: ' + result.state);
    if ((await one(pool, 'select state from cafe_ops.entries where id=$1', [r.request]))?.state !== expected)
      return false;
  }
  if (
    r.channel === 'gift' ||
    (await one(pool, 'select state from cafe_ops.dp_checks where reference=$1', [o.reference]))?.state ===
      'pending'
  )
    await record(pool, o, result);
  return true;
}
async function review(pool, reference, io) {
  const r = await one(
    pool,
    `select o.* from cafe_ops.dp_orders o join cafe_ops.dp_checks x using(reference) where reference=$1 and x.state='pending'`,
    [reference],
  );
  if (!r) return false;
  return finish(pool, r, await history(r.snapshot, io));
}
// Optional owner digest: claim a single batch before sending; never retry an ambiguous mail delivery.
async function digest(pool) {
  if (process.env.PLAN_ALERT_EMAIL !== 'true') return;
  const cfg = require('../../email/config').config();
  if (!cfg.owner || cfg.mode !== 'live') return;
  const batch = await atomic(pool, async (c) => {
    const last = await one(c, 'select notified from cafe_ops.dp_control for update');
    const pending = await one(
      c,
      "select count(*)::int n,max(seq) upto from cafe_ops.dp_events where kind='alert' and seq>$1",
      [last.notified],
    );
    if (!pending.n) return;
    await c.query('update cafe_ops.dp_control set notified=$1', [pending.upto]);
    return pending;
  });
  if (!batch) return;
  try {
    await require('../../email/email').sendEmail(
      {
        category: 'general',
        to: cfg.owner,
        subject: 'IA CAFÉ · Data plan review',
        html: `<p>${batch.n} new catalogue alert(s). Check Data Plan Management → Price Monitoring before approving plans.</p>`,
      },
      { pool },
    );
  } catch {
    await event(pool, 'notification', 'scheduler', 'Owner digest not confirmed', null, null, batch);
  }
}
async function tick(pool) {
  for (const r of await rows(
    pool,
    `select id from cafe_ops.dp_providers where (settings->>'minutes')::int>0 and (next_run is null or next_run<=now())`,
  ))
    await require('./sync').sync(pool, {
      id: r.id,
      actor: 'scheduler',
      why: 'Scheduled catalogue refresh',
      scheduled: true,
    });
  for (const r of await rows(
    pool,
    `select reference from cafe_ops.dp_checks where state='pending' and attempts<12 and checked<now()-interval '2 minutes' order by checked limit 10`,
  ))
    await review(pool, r.reference);
  await digest(pool);
}
function start(pool) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(pool);
    } catch {
      console.warn('Plan jobs deferred');
    } finally {
      busy = false;
    }
  }, 60000).unref();
}
module.exports = {
  enabled,
  relation,
  extra,
  valid,
  lookup,
  ref,
  reserve,
  send,
  history,
  record,
  finish,
  review,
  tick,
  start,
  interpret,
};
