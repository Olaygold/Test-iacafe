'use strict';
const fetch = require('node-fetch'),
  fast = require('./twofast'),
  { settle } = require('./settle');
const one = async (c, s, p) => (await c.query(s, p)).rows[0];
const key = () => process.env.A247_API_KEY?.trim() || process.env.API_247_API_KEY?.trim();
const ready = (p) => (p === 'VTU 3' ? !!fast.key() : p === 'VTU 2' && !!key());
const reference = () => 'A' + require('node:crypto').randomBytes(16).toString('hex');
const airType = (network) => (network === 'mtn' ? process.env.AMAKSUB_AIRTIME_TYPE?.trim() || 'VTU' : 'VTU');
const reserve = (c, r) =>
  c.query('insert into cafe_ops.air_watch(reference,channel,uid,request,provider) values($1,$2,$3,$4,$5)', [
    r.reference,
    r.channel,
    r.uid,
    r.request,
    r.provider,
  ]);
const samePhone = (p, q) => String(p).replace(/^\+?234/, '0') === q;
const same = (r, p, network, amount) =>
  samePhone(p, r.phone) && String(network).toLowerCase() === r.network && Number(amount) === Number(r.amount);
// Direct POST responses and history envelopes have different meanings.
function outcome(r, b, history = false, http = 200) {
  if (
    !b ||
    [102, 202, 408, 409, 429].includes(Number(b.code)) ||
    typeof b !== 'object' ||
    b.error ||
    b.success === false ||
    b.status === 'pending' ||
    (b.reference != null && b.reference !== r.reference) ||
    (b['request-id'] != null && b['request-id'] !== r.reference)
  )
    return 'pending';
  if (
    (b.service != null && b.service !== 'airtime') ||
    (b.amount != null && Number(b.amount) !== Number(r.amount)) ||
    (b.phone != null && !samePhone(b.phone, r.phone)) ||
    (b.network != null && String(b.network).toLowerCase() !== r.network)
  )
    return 'pending';
  if (
    r.provider === 'VTU 3' &&
    !history &&
    http === 400 &&
    b.status === 'error' &&
    b.success !== true &&
    b.data == null &&
    b.Status == null &&
    b.message === 'Insufficient wallet balance for this transaction.'
  )
    return 'refunded';
  if (r.provider === 'VTU 3' && history) {
    const d = b.data;
    return http === 200 &&
      b.status === 'success' &&
      d?.reference === r.reference &&
      same(r, d.beneficiary, d.network, d.amount) &&
      ['airtime', 'vtu', 'share & sell', 'awoof'].includes(String(d.type).toLowerCase()) &&
      d.status === 'Successful'
      ? 'success'
      : 'pending';
  }
  if (
    b.data?.status != null ||
    b.data?.reference != null ||
    (b.Status != null && b.Status !== 'successful' && b.Status !== 'failed')
  )
    return 'pending';
  if (r.provider === 'VTU 2') {
    if ((history || b.status === 'success') && (b['request-id'] !== r.reference || b.Status !== 'successful'))
      return 'pending';
    if (
      !history &&
      b.success !== true &&
      ((http === 200 &&
        b['request-id'] === r.reference &&
        ['failed', 'refunded'].includes(b.status) &&
        b.Status === 'failed') ||
        (http === 422 &&
          b.status === 'fail' &&
          b.Status === 'failed' &&
          b.message === 'Insufficient wallet balance'))
    )
      return 'refunded';
  }
  return http === 200 && b.status === 'success' && (!b.Status || b.Status === 'successful')
    ? 'success'
    : 'pending';
}
async function contact(r, history) {
  if (!ready(r.provider)) throw Error('Not configured');
  if (r.provider === 'VTU 3') {
    const api = require('../API/utils/provider_amaksub');
    let d;
    try {
      d = history
        ? await api.verifyTransaction(r.reference)
        : await api.airtime({
            networkId: { mtn: 1, airtel: 2, glo: 3, '9mobile': 4 }[r.network],
            amount: Number(r.amount),
            phoneNumber: r.phone,
            reference: r.reference,
            type: airType(r.network),
          });
    } catch (e) {
      if (!history && e.status === 400) return outcome(r, e.body, false, 400);
      throw e;
    }
    diagnostic(r.reference, history ? 'history_http' : 'purchase_http', null, d[Symbol.for('ia.httpStatus')]);
    return outcome(r, d, history, d[Symbol.for('ia.httpStatus')]);
  }
  const res = await fetch(
    'https://247api.com.ng/api/' + (history ? 'transaction/' + encodeURIComponent(r.reference) : 'airtime'),
    {
      method: history ? 'GET' : 'POST',
      timeout: 25000,
      redirect: 'error',
      size: 262144,
      headers: {
        Authorization: `${process.env.A247_AIRTIME_AUTH === 'Token' ? 'Token' : 'Bearer'} ${key()}`,
        'Content-Type': 'application/json',
      },
      body: history
        ? undefined
        : JSON.stringify({
            network: { mtn: 1, airtel: 4, glo: 2, '9mobile': 3 }[r.network],
            phone: r.phone,
            amount: String(r.amount),
            type: 'VTU',
            'request-id': r.reference,
            bypass: false,
          }),
    },
  );
  diagnostic(r.reference, history ? 'history_http' : 'purchase_http', null, res.status);
  return outcome(r, await res.json(), history, res.status ?? (res.ok ? 200 : 500));
}
async function load(pool, ref) {
  // Keep web vending independent of the developer ledger and its schema.
  const watch = await one(pool, 'select channel from cafe_ops.air_watch where reference=$1', [ref]);
  if (!watch || !['web', 'api'].includes(watch.channel)) return;
  const query =
    watch.channel === 'web'
      ? `select w.*, t.phone, t.service_id as network, t.amount, t.status as ledger
       from cafe_ops.air_watch w join transactions t on t.uid::text=w.uid and t.type='airtime'
       and t.request_id=w.request and t.provider=w.provider and t.transaction_ref=w.reference
       where w.channel='web' and w.reference=$1`
      : `select w.*, a.customer_id as phone, a.service_id as network, a.amount, a.status as ledger
       from cafe_ops.air_watch w join api_transactions a on a.uid::text=w.uid and a.request_id=w.request
       and a.category='airtime' and a.meta_data->>'provider_request_id'=w.reference
       where w.channel='api' and w.reference=$1`;
  const { rows } = await pool.query(query, [ref]);
  if (rows.length === 1 && rows[0].ledger) return rows[0];
}
// No payloads, headers, numbers, user identifiers or provider error text in logs.
function diagnostic(ref, stage, err, http) {
  const code = String(err?.code || err?.cause?.code || '');
  console.warn(
    '[air-delivery]',
    JSON.stringify({
      tag: require('node:crypto').createHash('sha256').update(String(ref)).digest('hex').slice(0, 10),
      stage,
      code: /^[A-Z0-9_]{3,32}$/.test(code) ? code : undefined,
      http: Number(http || err?.status || err?.httpStatus) || undefined,
    }),
  );
}
async function apply(pool, r, status, source) {
  const done = async (c) => {
    const x = await c.query(
      `update cafe_ops.air_watch set state=$2,note=$3,checked=now() where reference=$1 and state in ('pending','review')`,
      [r.reference, status, source],
    );
    if (x.rowCount !== 1) throw Error('Conflicting settlement');
  };
  if (status === 'pending')
    await pool.query(
      `update cafe_ops.air_watch set note=$2,checked=now(),state=case when attempts>=12 then 'review' else state end where reference=$1 and state in ('pending','review')`,
      [r.reference, source],
    );
  else if (r.channel === 'web') {
    const tx = await settle(
      pool,
      { uid: r.uid, request_id: r.request, provider: r.provider },
      status,
      status === 'success' ? 'Airtime delivered' : 'Refund credited',
      { source },
      done,
    );
    if (tx && status === 'success')
      await require('./rewards')
        .record(pool, r.uid, r.request)
        .catch(() => console.error('Referral reconciliation needed'));
  } else {
    const api = require('../API/controllers/_createOrder');
    if (status === 'success') await api.updateStatus(r.uid, r.request, 'completed-api', { source }, done);
    else await api.refund(r.uid, r.request, 'verified_refund', { source }, done);
  }
  const final = await load(pool, r.reference);
  if (status !== 'pending' && final && final.state !== status)
    await pool.query(
      `insert into cafe_ops.audit(actor,action,subject,reason) values('provider','order.conflict',$1,$2)`,
      [r.reference, source],
    );
  return final?.state || 'pending';
}
async function run(pool, ref, history = false) {
  let stage = 'claim';
  try {
    if (!history) {
      const claim = await pool.query(
        `update cafe_ops.air_watch set note='sending' where reference=$1 and state='pending' and note='awaiting_response' and attempts=0`,
        [ref],
      );
      if (!claim.rowCount) {
        diagnostic(ref, 'not_claimed');
        return 'pending';
      }
    }
    stage = 'ledger_lookup';
    const r = await load(pool, ref);
    if (
      !r ||
      !['pending', 'review'].includes(r.state) ||
      !['processing-api', 'pending', 'processing'].includes(r.ledger)
    ) {
      diagnostic(ref, 'ledger_not_eligible');
      return r?.state || 'review';
    }
    let status;
    try {
      stage = history ? 'history_contact' : 'purchase_contact';
      diagnostic(ref, stage);
      status = await contact(r, history);
    } catch (err) {
      diagnostic(ref, stage + '_error', err);
      stage = 'record_unconfirmed';
      return await apply(pool, r, 'pending', history ? 'lookup_unavailable' : 'response_unconfirmed');
    }
    stage = 'record_' + status;
    return await apply(pool, r, status, history ? 'history' : 'direct');
  } catch (err) {
    diagnostic(ref, stage + '_error', err);
    throw err;
  }
}
// Claim only status enquiries. Never call the vending path from a worker.
async function check(pool, ref, manual = false) {
  const x = await one(
    pool,
    `update cafe_ops.air_watch set attempts=attempts+1,due=now()+interval '2 minutes'*least(attempts+1,15),checked=now(),note='checking' where reference=$1 and ((state='pending' and due<=now()) or ($2 and state in ('pending','review') and (checked is null or checked<now()-interval '30 seconds'))) returning reference`,
    [ref, manual],
  );
  if (x) return run(pool, ref, true);
  return 'not_due';
}
async function tick(pool) {
  const list = (
    await pool.query(
      "select reference from cafe_ops.air_watch where state='pending' and due<=now() order by due limit 8",
    )
  ).rows;
  for (const x of list)
    try {
      await check(pool, x.reference);
    } catch {
      console.error('Airtime history check deferred');
    }
}
async function event(pool, d) {
  const r = await load(pool, d['request-id']);
  if (
    !r ||
    r.provider !== 'VTU 3' ||
    !same(r, d.phone_number, d.network, d.amount) ||
    (d.volume != null && Number(d.volume) !== Number(r.amount))
  )
    return false;
  if (d.event === 'transaction.success' && d.status === 'success')
    return apply(pool, r, 'success', 'signed_event');
  if (d.event === 'transaction.failed' && d.status === 'fail')
    return apply(pool, r, 'refunded', 'signed_event');
  return false;
}
module.exports = {
  ready,
  reference,
  airType,
  reserve,
  outcome,
  contact,
  send: (pool, ref) => run(pool, ref),
  check,
  tick,
  event,
};
