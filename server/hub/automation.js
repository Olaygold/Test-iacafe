'use strict';
const {
  rows,
  one,
  check,
  number,
  text,
  uuid,
  phone,
  digest,
  config,
  gate,
  wrap,
  notice,
  id,
  atomic,
} = require('./core');
const { isDeepStrictEqual: same } = require('util'),
  orders = require('../plans/orders'),
  rates = require('../../lib/rates'),
  hooks = require('../../API/utils/webhooks');
const nets = ['', 'mtn', 'glo', '9mobile', 'airtel'];
const actor = (req) =>
  req.api
    ? { uid: req.api.uid, channel: 'api', key: req.api.keyId }
    : { uid: req.session.user.uid, channel: 'web', key: null };
const subject = (r) => ({ uid: r.uid, channel: r.channel, key: r.key_id });
const emit = (c, a, event, data) => (a.channel === 'api' ? hooks.queue(a.uid, event, data, c) : null);
const scope = (kind, sched) => `${sched ? 'scheduled' : 'bulk'}-${kind}`;
async function allowed(c, a, kind, sched, execute = false) {
  const x = await config(c, a.uid, true);
  check(['airtime', 'data'].includes(kind));
  gate(x, scope(kind, sched));
  if (x.tier > 0)
    check(
      x.rank >= x.tier &&
        (await one(
          c,
          "select 1 from cafe_ops.hub_kyc where uid=$1 and mode='live' and state='verified'",
          a.uid,
        )),
      'Account not eligible. Contact support.',
      403,
    );
  if (a.channel === 'api') {
    const key = await one(
      c,
      'select scopes from user_api_keys where uid=$1 and id=$2 and active and revoked_at is null for share',
      a.uid,
      a.key,
    );
    check(
      key &&
        [sched ? 'schedules' : 'bulk', kind === 'airtime' ? 'airtime' : 'budget-data'].every((k) =>
          key.scopes.includes(k),
        ),
      'API key not authorized for this service.',
      403,
    );
  }
  if (execute) {
    check(
      process.env.CHECKOUT_ENABLED === 'true' &&
        process.env.FULFILL_UPSTREAM === 'true' &&
        process.env.HUB_WORKER_ENABLED === 'true',
      'Checkout is on hold.',
      503,
    );
    check(
      (await one(c, 'select enabled from cafe_ops.switches where service=$1 for share', kind))?.enabled,
      'Service paused.',
      409,
    );
  }
  return x;
}
async function quote(c, a, kind, r) {
  check(r && typeof r === 'object');
  const mobile = phone(r.phone);
  if (kind === 'airtime') {
    const network = String(r.network || '').toLowerCase();
    check(nets.indexOf(network) > 0, 'Choose a network.');
    const face = number(r.amount, 50, 50000) * 100;
    const provider =
      (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim() === 'amaksub'
        ? 'amaksub'
        : '247';
    const rate = await rates.get(
      c,
      `airtime.${a.channel}.${provider}` + (a.channel === 'api' ? '.' + network : ''),
    );
    const charge = face - rates.discount(face, rate);
    return { phone: mobile, network, amount: r.amount, provider, charge: number(charge, 1), fee: 0 };
  }
  const plan = number(r.plan, 1, 2147483647);
  const p = await orders.lookup(c, plan, true);
  check(p?.managed, 'Plan unavailable. Refresh the catalogue.');
  const network = nets[p.network_id];
  check(!r.network || network === String(r.network).toLowerCase(), 'Plan network changed.');
  return {
    phone: mobile,
    plan,
    network,
    name: p.name,
    category: p.data_type,
    validity: p.validity,
    provider: p.provider,
    code: p.data_plan,
    charge: number(Math.round(Number(a.channel === 'api' ? p.api_user_price : p.user_price) * 100), 1),
    fee: 0,
  };
}
function clean({ provider, code, ...q }) {
  return q;
}
async function preview(c, a, b) {
  const x = await allowed(c, a, b.kind, false);
  check(
    Array.isArray(b.recipients) && b.recipients.length && b.recipients.length <= x.batchLimit,
    'Recipient limit: ' + x.batchLimit,
  );
  const seen = new Set(),
    items = [],
    quotes = [];
  let total = 0;
  for (const [index, r] of b.recipients.entries()) {
    try {
      const q = await quote(c, a, b.kind, r);
      check(!seen.has(q.phone), 'Duplicate phone number.');
      seen.add(q.phone);
      total += q.charge;
      quotes.push(q);
      items.push({ index, ...clean(q) });
    } catch (e) {
      if (!e.safe) throw e;
      items.push({ index, error: e.message });
    }
  }
  const valid = quotes.length;
  const result = {
    kind: b.kind,
    total,
    serviceCost: total,
    fees: 0,
    currency: 'NGN',
    unit: 'kobo',
    count: items.length,
    valid,
    invalid: items.length - valid,
    items,
  };
  if (valid !== items.length) return result;
  check(total <= x.maxKobo, 'Order exceeds the configured limit.');
  const batch = id();
  const t = await one(
    c,
    `insert into cafe_ops.hub_batches(id,uid,channel,key_id,kind,total) values($1,$2,$3,$4,$5,$6) returning created+interval '10 minutes' expires`,
    batch,
    a.uid,
    a.channel,
    a.key,
    b.kind,
    total,
  );
  await insertItems(c, batch, quotes);
  return { ...result, batch, expires: t.expires };
}
async function insertItems(c, batch, quotes) {
  for (const [i, q] of quotes.entries())
    await c.query(
      "insert into cafe_ops.hub_items(id,batch,position,quote,state,reference) values($1,$2,$3,$4,'draft',$5)",
      [id(), batch, i, q, orders.ref()],
    );
}
async function authorize(c, a, batch, expected, pin, scheduled = false) {
  const b = await one(
    c,
    'select * from cafe_ops.hub_batches where id=$1 and uid=$2 and channel=$3 for update',
    uuid(batch),
    a.uid,
    a.channel,
  );
  check(b, 'Batch not found.', 404);
  check(b.total === expected && String(b.key_id) === String(a.key), 'Confirmation mismatch.', 409);
  if (b.confirmed) return { batch, state: 'accepted' };
  check(+b.created + 600000 > Date.now(), 'Preview expired.', 409);
  const x = await allowed(c, a, b.kind, scheduled, true);
  const u = await one(
    c,
    'select balance,pin from users where uid=$1 and is_locked is not true for update',
    a.uid,
  );
  check(u, 'Account unavailable.', 403);
  if (!scheduled) await verifyPin(a, u, pin);
  const items = await rows(c, 'select * from cafe_ops.hub_items where batch=$1 order by position', batch);
  const used = await one(
    c,
    `select count(*)::int n from cafe_ops.hub_batches b join cafe_ops.hub_items i on i.batch=b.id where b.uid=$1 and b.confirmed>now()-interval '24 hours'`,
    a.uid,
  );
  check(
    items.length <= x.batchLimit && used.n + items.length <= x.dailyLimit && b.total <= x.maxKobo,
    'Transaction limit reached.',
    429,
  );
  let balance = Math.round(Number(u.balance) * 100);
  check(Number.isSafeInteger(balance) && balance >= b.total, 'Insufficient wallet balance.', 402);
  for (const i of items) {
    const q = i.quote;
    check(same(q, await quote(c, a, b.kind, q)), 'Price or plan changed. Review again.', 409);
    if (b.kind === 'airtime')
      check(
        q.provider === 'amaksub' ? require('../../lib/twofast').key() : process.env.A247_API_KEY,
        'Airtime provider unavailable.',
        503,
      );
    const after = balance - q.charge;
    await c.query(
      `insert into transactions(uid,type,status,request_id,transaction_ref,amount,amount_charged,fee,balance_before,balance_after,phone,service_id,product,provider,message,created_at,updated_at) values($1,$2,'queued',$3,$3,$4,$4,0,$5,$6,$7,$8,$9,$10,'Order queued',now(),now())`,
      [
        a.uid,
        'hub_' + b.kind,
        i.reference,
        q.charge / 100,
        balance / 100,
        after / 100,
        q.phone,
        q.network,
        q.name || 'Airtime',
        q.provider,
      ],
    );
    balance = after;
    await c.query("update cafe_ops.hub_items set state='queued',updated=now() where id=$1", [i.id]);
  }
  await c.query('update users set balance=$1 where uid=$2', [balance / 100, a.uid]);
  await c.query('update cafe_ops.hub_batches set confirmed=now() where id=$1', [batch]);
  await emit(c, a, 'batch.accepted', { batch, total: b.total, recipients: items.length });
  return { batch, state: 'accepted' };
}
async function verifyPin(a, u, pin) {
  if (a.channel === 'web')
    check(
      u?.pin &&
        typeof pin === 'string' &&
        /^\d{4}$/.test(pin) &&
        (await require('bcrypt').compare(pin, u.pin)),
      'Check your transaction PIN.',
      403,
    );
}
async function report(c, a, batch) {
  const b = await one(
    c,
    'select id,kind,created,total,confirmed,schedule from cafe_ops.hub_batches where id=$1 and uid=$2 and channel=$3',
    uuid(batch),
    a.uid,
    a.channel,
  );
  check(b, 'Batch not found.', 404);
  const items = (
    await rows(
      c,
      'select position,reference,quote,state,reason from cafe_ops.hub_items where batch=$1 order by position',
      batch,
    )
  ).map(({ quote, ...r }) => ({ ...r, ...clean(quote) }));
  const counts = {
    successful: 0,
    failed: 0,
    pending_verification: 0,
    refunded: 0,
    processing: 0,
    queued: 0,
    draft: 0,
  };
  for (const r of items) counts[r.state]++;
  const processed = items.length - counts.queued - counts.processing - counts.draft;
  return {
    ...b,
    count: items.length,
    processed,
    counts,
    state: !b.confirmed
      ? 'draft'
      : processed < items.length
        ? 'processing'
        : counts.pending_verification
          ? 'pending_verification'
          : counts.successful === items.length
            ? 'successful'
            : 'completed_with_errors',
    items,
  };
}
async function settle(c, ref, state, reason, unsent = false) {
  const r = await one(
    c,
    `select i.*,b.uid,b.channel,b.kind,b.schedule from cafe_ops.hub_items i join cafe_ops.hub_batches b on b.id=i.batch where reference=$1 for update of i`,
    ref,
  );
  if (r?.state === 'pending_verification' && state === r.state) return false;
  if (!r || !(unsent ? r.state === 'queued' : ['processing', 'pending_verification'].includes(r.state)))
    return false;
  if (state === 'refunded') {
    const v = await one(
      c,
      'update users set balance=balance+$2 where uid=$1 returning balance',
      r.uid,
      r.quote.charge / 100,
    );
    await c.query(
      `insert into transactions(uid,type,status,request_id,transaction_ref,amount,fee,balance_before,balance_after,message,created_at) values($1,'hub_refund','success',$2,$2,$3,0,$4,$5,'Verified return',now())`,
      [
        r.uid,
        'R' + ref,
        r.quote.charge / 100,
        (Math.round(v.balance * 100) - r.quote.charge) / 100,
        v.balance,
      ],
    );
  }
  await c.query(
    'update cafe_ops.hub_items set state=$2,reason=$3,updated=now(),next_check=now()+make_interval(mins=>2) where reference=$1',
    [ref, state, reason],
  );
  await c.query(
    'update transactions set status=$2,message=$3,updated_at=now() where request_id=$1 and uid=$4 and type=$5',
    [ref, state === 'successful' ? 'success' : state, reason, r.uid, 'hub_' + r.kind],
  );
  await emit(c, r, 'batch.item', { batch: r.batch, reference: ref, state });
  if (r.schedule) {
    const s = await one(c, 'select notify from cafe_ops.hub_schedules where id=$1', r.schedule);
    if (['after', 'both'].includes(s.notify))
      await notice(c, r.uid, 'Scheduled ' + r.kind, reason + ' · ' + ref);
  }
  return true;
}
async function dispatch(pool, send = deliver) {
  const work = await atomic(pool, async (c) => {
    const r = await one(
      c,
      `select i.*,b.uid,b.channel,b.key_id,b.kind,b.schedule from cafe_ops.hub_items i join cafe_ops.hub_batches b on b.id=i.batch where i.state='queued' order by i.updated,i.position limit 1 for update of i skip locked`,
    );
    if (!r) return;
    const q = r.quote,
      a = subject(r);
    try {
      await allowed(c, a, r.kind, !!r.schedule, true);
      check(
        await one(c, 'select uid from users where uid=$1 and is_locked is not true for share', a.uid),
        'Account unavailable.',
      );
      check(same(q, await quote(c, a, r.kind, q)), 'Price changed.');
      if (r.kind === 'data')
        r.snapshot = await orders.reserve(c, {
          uid: a.uid,
          id: q.plan,
          request: r.reference,
          reference: r.reference,
          channel: 'hub-' + r.channel,
          amount: q.charge,
          phone: q.phone,
          provider: q.provider,
          code: q.code,
          network: nets.indexOf(q.network),
        });
      else
        check(
          q.provider === 'amaksub' ? require('../../lib/twofast').key() : process.env.A247_API_KEY,
          'Provider unavailable.',
        );
    } catch (e) {
      if (!e.safe && !e.publicStatus) throw e;
      await settle(c, r.reference, 'refunded', 'Not dispatched. Wallet returned.', true);
      return { skip: true };
    }
    await c.query("update cafe_ops.hub_items set state='processing',updated=now() where id=$1", [r.id]);
    await c.query(
      "update transactions set status='processing',message='Checking delivery' where uid=$1 and request_id=$2",
      [r.uid, r.reference],
    );
    return r;
  });
  if (!work) return false;
  if (work.skip) return true;
  let result;
  try {
    result = await send(work);
  } catch {}
  if (work.snapshot && result?.state === 'delivered')
    await orders.finish(
      pool,
      { channel: 'hub-' + work.channel, snapshot: work.snapshot, request: work.reference, uid: work.uid },
      result,
    );
  else
    await atomic(pool, (c) =>
      settle(
        c,
        work.reference,
        result?.state === 'delivered' ? 'successful' : 'pending_verification',
        result?.state === 'delivered' ? 'Delivered' : 'Checking delivery. Do not resend.',
      ),
    );
  return true;
}
async function deliver(r) {
  if (r.snapshot) return orders.send(r.snapshot);
  const q = r.quote,
    ref = r.reference;
  if (q.provider === 'amaksub') {
    const d = await require('../../API/utils/provider_amaksub').airtime({
      networkId: [0, 1, 3, 4, 2][nets.indexOf(q.network)],
      amount: q.amount,
      phoneNumber: q.phone,
      reference: ref,
      type: process.env.AMAKSUB_AIRTIME_TYPE || 'Share & Sell',
    });
    if (d?.status === 'success' && d.success !== false && d.reference === ref) return { state: 'delivered' };
  } else {
    const d = await require('../../routes/airtime').sendGift('247', ref, q.phone, q.network, q.amount);
    if (d.status === 'success' && d.raw?.['request-id'] === ref) return { state: 'delivered' };
  }
  return { state: 'pending' };
}
async function airEvent(pool, d) {
  const ref = d['request-id'];
  if (!/^D[\da-f]{32}$/.test(ref)) return;
  await atomic(pool, async (c) => {
    const r = await one(
      c,
      `select quote from cafe_ops.hub_items i join cafe_ops.hub_batches b on i.batch=b.id where i.reference=$1 and b.kind='airtime'`,
      ref,
    );
    const q = r?.quote;
    if (
      q?.provider !== 'amaksub' ||
      String(d.phone_number).slice(-10) !== q.phone.slice(-10) ||
      String(d.network).toLowerCase() !== q.network ||
      Number(d.amount) !== q.amount
    )
      return;
    if (d.event === 'transaction.failed' && d.status === 'fail')
      await settle(c, ref, 'refunded', 'Signed failure. Wallet returned.');
    if (d.event === 'transaction.success' && d.status === 'success')
      await settle(c, ref, 'successful', 'Delivered');
  });
}
const publicSchedule = ({ uid, channel, key_id, quote, ...s }) => ({ ...s, recipient: clean(quote) });
async function scheduleInput(c, a, b) {
  await allowed(c, a, b.kind, true);
  const q = await quote(c, a, b.kind, b.recipient);
  const tz = b.timezone || 'Africa/Lagos',
    f = b.frequency || 'once',
    n = number(b.interval ?? 1, 1, 365),
    count = f === 'once' ? 1 : number(b.count, 1, 365),
    fund = b.funding || 'pause',
    notify = b.notify || 'after';
  check(
    ['once', 'daily', 'weekly', 'monthly'].includes(f) &&
      ['pause', 'skip'].includes(fund) &&
      ['none', 'before', 'after', 'both'].includes(notify),
  );
  check(await one(c, 'select 1 from pg_timezone_names where name=$1', text(tz, 64)), 'Unknown time zone.');
  const rx = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
  check(rx.test(b.start) && (!b.end || rx.test(b.end)), 'Use local date and time.');
  let t;
  try {
    t = await one(
      c,
      `select $1::timestamp at time zone $2 as due, $3::timestamp at time zone $2 as ends,to_char(($1::timestamp at time zone $2) at time zone $2,'YYYY-MM-DD"T"HH24:MI') canonical`,
      b.start,
      tz,
      b.end || null,
    );
  } catch {
    check(false, 'Invalid date.');
  }
  check(
    t.canonical === b.start && +t.due > Date.now() && (!t.ends || t.ends >= t.due),
    'Choose a valid future time in this zone.',
  );
  return {
    recipient: clean(q),
    due: t.due,
    ends: t.ends,
    frequency: f,
    interval: n,
    count,
    timezone: tz,
    funding: fund,
    notify,
    kind: b.kind,
    quote: q,
  };
}
async function saveSchedule(c, a, b, old) {
  const v = await scheduleInput(c, a, b);
  if (!b.confirm) {
    const { quote, ...review } = v;
    return { review, confirmation: digest(JSON.stringify(v)) };
  }
  check(b.confirm === true && b.confirmation === digest(JSON.stringify(v)), 'Review schedule again.', 409);
  await allowed(c, a, b.kind, true, true);
  const u = await one(c, 'select pin from users where uid=$1 and is_locked is not true for update', a.uid);
  check(u);
  await verifyPin(a, u, b.pin);
  check(!old || (old.kind === b.kind && ['paused', 'active'].includes(old.state)));
  const sid = old?.id || id();
  const args = [
    sid,
    a.uid,
    a.channel,
    a.key,
    b.kind,
    v.quote,
    v.timezone,
    b.start,
    v.due,
    v.ends,
    v.frequency,
    v.interval,
    v.count,
    v.funding,
    v.notify,
  ];
  if (!old) {
    check(
      (
        await one(
          c,
          "select count(*)::int n from cafe_ops.hub_schedules where uid=$1 and state in ('active','paused')",
          a.uid,
        )
      ).n < 50,
      'Schedule limit reached.',
    );
    await c.query(
      'insert into cafe_ops.hub_schedules(id,uid,channel,key_id,kind,quote,tz,anchor,next_run,ends,frequency,every_n,remaining,behaviour,notify) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)',
      args,
    );
  } else
    await c.query(
      `update cafe_ops.hub_schedules set key_id=$4,kind=$5,quote=$6,tz=$7,anchor=$8,next_run=$9,ends=$10,frequency=$11,every_n=$12,remaining=$13,behaviour=$14,notify=$15,reminded=false,revision=revision+1 where id=$1 and uid=$2 and channel=$3`,
      args,
    );
  await emit(c, a, 'schedule.changed', { schedule: sid, action: old ? 'updated' : 'created' });
  return { schedule: sid, next: v.due };
}
async function runDue(pool) {
  return atomic(pool, async (c) => {
    const s = await one(
      c,
      `select * from cafe_ops.hub_schedules where state='active' and next_run<=now() order by next_run limit 1 for update skip locked`,
    );
    if (!s) return false;
    const a = subject(s),
      batch = id(),
      q = s.quote;
    await c.query(
      'insert into cafe_ops.hub_batches(id,uid,channel,key_id,kind,total,schedule,occurrence) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [batch, s.uid, s.channel, s.key_id, s.kind, q.charge, s.id, s.next_run],
    );
    await insertItems(c, batch, [q]);
    let pause = false,
      reason;
    await c.query('savepoint execute');
    try {
      check(!s.ends || +s.ends >= +s.next_run, 'Schedule expired.');
      check(Date.now() - s.next_run.getTime() < 3600000, 'Missed execution window.');
      await authorize(c, a, batch, q.charge, null, true);
    } catch (e) {
      if (!e.safe) throw e;
      await c.query('rollback to execute');
      reason = e.message;
      pause = e.safe !== 402 || s.behaviour === 'pause';
      await c.query("update cafe_ops.hub_items set state='failed',reason=$2 where batch=$1", [batch, reason]);
      await c.query('update cafe_ops.hub_batches set confirmed=now() where id=$1', [batch]);
      await notice(c, s.uid, 'Scheduled purchase not sent', reason);
    }
    const step = { daily: '1 day', weekly: '7 days', monthly: '1 month', once: '1 day' }[s.frequency];
    const t = await one(
      c,
      `select min(due) due from (select (anchor+($2::interval * ($3::int*n))) at time zone tz due from cafe_ops.hub_schedules,generate_series(1,400) n where id=$1) t where due>now()`,
      s.id,
      step,
      s.every_n,
    );
    const next = t.due;
    const state =
      s.remaining <= 1 || !next || (s.ends && next > s.ends) ? 'completed' : pause ? 'paused' : 'active';
    await c.query(
      'update cafe_ops.hub_schedules set state=$2,previous=next_run,next_run=coalesce($3,next_run),remaining=remaining-1,reminded=false,revision=revision+1 where id=$1',
      [s.id, state, next],
    );
    await emit(c, a, 'schedule.executed', {
      schedule: s.id,
      batch,
      state: reason ? 'failed' : 'queued',
      reason,
    });
    return true;
  });
}
// Read-only status lookup, never a second purchase. A missing or negative lookup is not a refund authorization.
async function reconcile(
  pool,
  lookup = (ref) => require('../../API/utils/provider_amaksub').verifyTransaction(ref),
) {
  const r = await atomic(pool, (c) =>
    one(
      c,
      `with due as (select i.id from cafe_ops.hub_items i join cafe_ops.hub_batches b on b.id=i.batch where i.state='pending_verification' and i.rechecks<12 and i.next_check<=now() and (b.kind='data' or i.quote->>'provider'='amaksub') order by i.next_check limit 1 for update of i skip locked) update cafe_ops.hub_items i set rechecks=rechecks+1,next_check=now()+make_interval(mins=>least(120,2*(1<<rechecks))) from due where i.id=due.id returning i.reference,i.quote`,
    ),
  );
  if (!r) return;
  if (r.quote.plan) return orders.review(pool, r.reference);
  const res = await lookup(r.reference),
    d = res?.data,
    q = r.quote;
  if (
    res?.success === false ||
    res?.status !== 'success' ||
    d?.status !== 'Successful' ||
    d.reference !== r.reference ||
    String(d.network).toLowerCase() !== q.network ||
    String(d.beneficiary).slice(-10) !== q.phone.slice(-10) ||
    Number(d.amount) !== q.amount ||
    String(d.type).toLowerCase() !== 'airtime'
  )
    return;
  await atomic(pool, (c) => settle(c, r.reference, 'successful', 'Delivery verified.'));
}
async function tick(pool) {
  await atomic(pool, async (c) => {
    for (const i of await rows(
      c,
      "select reference from cafe_ops.hub_items where state='processing' and updated<now()-interval '3 minutes' limit 20 for update skip locked",
    ))
      await settle(c, i.reference, 'pending_verification', 'Awaiting verification. Do not resend.');
    for (const s of await rows(
      c,
      `update cafe_ops.hub_schedules set reminded=true where state='active' and not reminded and notify in ('before','both') and next_run between now() and now()+interval '15 minutes' returning uid,kind`,
    ))
      await notice(c, s.uid, 'Upcoming purchase', 'Your ' + s.kind + ' order is due within 15 minutes.');
  });
  for (let n = 0; n < 10 && (await runDue(pool)); n++);
  for (let n = 0; n < 10 && (await dispatch(pool)); n++);
  await reconcile(pool);
}
async function handle(c, a, op, b, params) {
  const { batch, schedule } = params;
  if (op === 'batches')
    return {
      batches: await rows(
        c,
        `select b.id,b.created,b.kind,b.total,count(i.id)::int count,count(*) filter(where i.state='successful')::int successful,count(*) filter(where i.state in ('queued','processing','pending_verification'))::int pending from cafe_ops.hub_batches b join cafe_ops.hub_items i on b.id=i.batch where b.uid=$1 and b.channel=$2 and b.confirmed is not null group by b.id order by b.created desc limit 100`,
        a.uid,
        a.channel,
      ),
    };
  if (op === 'report') return report(c, a, batch);
  if (op === 'preview') return preview(c, a, b);
  if (op === 'confirm') {
    check(b.confirm === true, 'Final confirmation required.');
    return authorize(c, a, batch, b.total, b.pin);
  }
  if (op === 'list')
    return {
      schedules: (
        await rows(
          c,
          `select s.*,r.* from cafe_ops.hub_schedules s cross join lateral (select count(*)::int runs,count(*) filter(where i.state in ('failed','refunded'))::int failures from cafe_ops.hub_batches b join cafe_ops.hub_items i on i.batch=b.id where b.schedule=s.id) r where s.uid=$1 and s.channel=$2 order by s.created desc limit 200`,
          a.uid,
          a.channel,
        )
      ).map(publicSchedule),
    };
  if (op === 'create') return saveSchedule(c, a, b);
  const s = await one(
    c,
    'select * from cafe_ops.hub_schedules where uid=$1 and channel=$2 and id=$3 for update',
    a.uid,
    a.channel,
    uuid(schedule),
  );
  check(s, 'Schedule not found.', 404);
  if (op === 'get') return { schedule: publicSchedule(s) };
  if (op === 'history')
    return {
      executions: await rows(
        c,
        'select b.id,b.occurrence,b.total,i.state,i.reference,i.reason from cafe_ops.hub_batches b join cafe_ops.hub_items i on b.id=i.batch where b.schedule=$1 order by b.occurrence desc limit 365',
        s.id,
      ),
    };
  check(b.revision === s.revision, 'Refresh schedule first.', 409);
  if (op === 'update') return saveSchedule(c, a, b, s);
  check(['active', 'paused'].includes(s.state), 'Schedule already closed.', 409);
  if (op === 'resume') {
    check(s.state === 'paused' && +s.next_run > Date.now(), 'Edit the next execution time first.');
    await allowed(c, a, s.kind, true, true);
    check(String(s.key_id) === String(a.key), 'Use the original key or edit the schedule.');
    await verifyPin(a, await one(c, 'select pin from users where uid=$1', a.uid), b.pin);
  }
  const state = { resume: 'active', pause: 'paused', cancel: 'cancelled' }[op];
  check(state);
  await c.query('update cafe_ops.hub_schedules set state=$2,revision=revision+1 where id=$1', [s.id, state]);
  await emit(c, a, 'schedule.changed', { schedule: s.id, state });
  return { schedule: s.id, state, revision: s.revision + 1 };
}
const endpoints = [
  ['get', '/bulk', 'batches'],
  ['post', '/bulk/preview', 'preview'],
  ['post', '/bulk/:batch/confirm', 'confirm'],
  ['get', '/bulk/:batch', 'report'],
  ['get', '/schedules', 'list'],
  ['post', '/schedules', 'create'],
  ['get', '/schedules/:schedule', 'get'],
  ['get', '/schedules/:schedule/history', 'history'],
  ...['update', 'pause', 'resume', 'cancel'].map((op) => ['post', '/schedules/:schedule/' + op, op]),
];
function mount(router, pool, auth) {
  const limit = require('express-rate-limit')({
    windowMs: 60000,
    max: 20,
    keyGenerator: (r) => String(actor(r).uid),
  });
  for (const [method, path, op] of endpoints)
    router[method](
      path,
      auth,
      ...(method === 'post' ? [limit] : []),
      wrap((req) =>
        atomic(pool, async (c) => {
          const a = actor(req),
            b = req.body || {};
          if (method === 'get') return handle(c, a, op, b, req.params);
          check(req.is('application/json'), 'Send JSON.');
          const nonce = text(req.get('Idempotency-Key'), 96, 12);
          const { pin, ...safe } = b,
            h = digest(JSON.stringify([op, req.params, safe]));
          await c.query(
            'insert into cafe_ops.hub_commands(uid,channel,nonce,digest) values($1,$2,$3,$4) on conflict do nothing',
            [a.uid, a.channel, nonce, h],
          );
          const old = await one(
            c,
            'select digest,result from cafe_ops.hub_commands where uid=$1 and channel=$2 and nonce=$3 for update',
            a.uid,
            a.channel,
            nonce,
          );
          check(old.digest === h, 'Idempotency key already used.', 409);
          if (old.result) return old.result;
          const result = await handle(c, a, op, b, req.params);
          await c.query(
            'update cafe_ops.hub_commands set result=$4 where uid=$1 and channel=$2 and nonce=$3',
            [a.uid, a.channel, nonce, result],
          );
          return result;
        }),
      ),
    );
}
module.exports = { reconcile, mount, dispatch, settle, runDue, tick, airEvent };
