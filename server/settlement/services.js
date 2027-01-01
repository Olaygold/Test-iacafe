'use strict';
// Durable intent is written in the existing checkout transaction, never in a later poll.
const p = require('./providers'),
  s = require('./store'),
  policy = require('./policy');
const routes = {
  'web-airtime': ['247', 'vtu'],
  'api-airtime': ['247', 'vtu'],
  'api-cable': ['vtu'],
  'api-betting': ['vtu'],
  'api-data': ['vtu'],
  'web-tv': ['vtu'],
};
function selected(source, service, vendor) {
  const profile = source + '-' + service,
    provider = p.route({ source, service, vendor });
  return routes[profile]?.includes(provider) && policy.enabled(provider, profile)
    ? { provider, profile }
    : null;
}
async function reserve(c, x) {
  const { source, service, vendor, uid, ref, client } = x;
  const route = selected(source, service, vendor);
  if (!route || !p.validRef(ref) || !x.customer || !x.serviceId)
    throw Error('Invalid settlement binding');
  const { provider, profile } = route,
    account = p.account(provider);
  const api = source === 'api';
  if (api && !/^(true|1|on|yes)$/i.test(String(process.env.FULFILL_UPSTREAM || '')))
    throw Error('Upstream disabled');
  const ready = await s.one(
    c,
    `select name from ia_settle.controls where name=$1 and enabled and heartbeat>now()-interval '2 minutes' for share`,
    [provider],
  );
  if (
    !account ||
    !ready ||
    !(await require('./ownership').verify(c)) ||
    (await require('./ownership').legacy(c, { source, uid, client_ref: client, ref }))
  )
    throw Error('Settlement unavailable');
  const debit = await c.query(
    `select ia_settle_id,${s.heldSQL} held,type,request_id,status,balance_before::text b0,balance_after::text b1,amount::text gross,amount_charged::text charge from public.transactions where uid=$1 and (request_id=$2 or transaction_ref=$2) for update`,
    [uid, client],
  );
  const t = debit.rows[0],
    amount = p.cents(x.debit),
    gross = p.cents(x.gross);
  if (
    debit.rowCount !== 1 ||
    t.held ||
    t.type !== (api ? service + '_api_debit' : service) ||
    t.request_id !== client ||
    !amount ||
    !gross ||
    amount > gross ||
    p.cents(t.b0) == null ||
    p.cents(t.b1) == null ||
    p.cents(t.b0) - p.cents(t.b1) !== amount ||
    p.cents(api ? t.gross : t.charge) !== amount ||
    !s.open(t.status)
  )
    throw Error('Unverified debit');
  const check = await s.one(
    c,
    `select balance::text balance,exists(select from public.transactions where (request_id=$2 or transaction_ref=$2) and ia_settle_id<>$3) or exists(select from public.api_transactions where meta_data->>'provider_request_id'=$2 and not ($4::boolean and uid=$1 and request_id=$5)) conflict from public.users where uid=$1 for update`,
    [uid, ref, t.ia_settle_id, api, client],
  );
  if (!check || check.conflict || p.cents(check.balance) !== p.cents(t.b1))
    throw Error('Ambiguous reference');
  const bound = {
    profile,
    account,
    ledgerKey: String(t.ia_settle_id),
    before: p.cents(t.b0),
    after: p.cents(t.b1),
    debit: amount,
    gross,
    customer: String(x.customer),
    serviceId: String(x.serviceId),
    variation: String(x.variation || ''),
  };
  await require('./finance').authorize(c, provider, bound);
  const j = await s.one(
    c,
    `insert into ia_settle.jobs(source,origin_id,uid,client_ref,ref,provider,service,bound,reason,due) values($1,$2,$3,$4,$5,$6,$7,$8,'dispatching',now()+interval '4 minutes') returning *`,
    [source, api ? x.id : t.ia_settle_id, uid, client, ref, provider, service, bound],
  );
  await s.audit(c, j, 'debit_bound', { profile, debit: amount });
  return j;
}
// Never replay a timed-out POST. The job exists even if the process dies before this update.
async function send(source, id, purchase) {
  let response;
  try {
    response = await purchase();
  } catch (e) {
    response = e?.body;
  }
  try {
    await s.sent(require('../../db').pool, source, id, s.hint(response));
  } catch {
    console.error('[Settlement] dispatch receipt unavailable; reconcile original request');
  }
}
async function api(res, r, request_id, purchase) {
  await send('api', r.order_id, purchase);
  return res.status(202).json({
    success: true,
    status: 'processing',
    request_id,
    order_id: r.order_id,
    data: { request_id, order_id: r.order_id, amount_charged: r.amount_charged },
    message: 'Checking delivery. Do not repurchase.',
    next_action: 'check_status',
  });
}
module.exports = { routes, selected, reserve, send, api };
