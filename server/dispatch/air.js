'use strict';
// Reuse the same vend functions as checkout. No HTTP loopback or second wallet debit.
const { P, Q, I, tx, one, need, log } = require('./core');
function routes(channel, amount, ref, phone, network) {
  return (
    channel === 'web' ? require('../../routes/airtime') : require('../../API/controllers/airtime')
  ).dispatchRoutes(ref, phone, network, amount);
}
const account = (channel, name) => (channel === 'web' && name === 'VTU 3' ? 'Contract airtime' : name);
async function reserve(j, name) {
  const gateway = account(j.channel, name);
  await tx(async (c) => {
    const r = await one(
      c,
      `UPDATE ${Q} SET provider=$2,route_history=array_append(route_history,$2::text),due=now()+interval '3 minutes' WHERE id=$1 AND state='sending' AND lease IS NULL AND NOT ($2=ANY(route_history)) AND due>now() RETURNING id`,
      [j.id, gateway],
    );
    need(r, 'Attempt no longer active.', 409);
    const t = await c.query(
      `UPDATE transactions SET provider=$1 WHERE id=$2 AND uid=$3 AND status='processing' AND type='bulk_airtime' AND request_id=$4`,
      [name, j.ledger, j.uid, j.source_id],
    );
    need(t.rowCount === 1, 'Charge changed.', 409);
    await log(c, j.ref, 'attempt', gateway);
  });
  j.provider = gateway;
}
function verdict(j, v) {
  const b = v?.raw,
    d = b?.data || {},
    http = v?.http ?? 200;
  if (http === 404 || require('./attempt').missing(b)) return 'pending';
  if (!b || typeof b !== 'object' || http === 202 || [102, 202, 408, 409, 429].includes(+b.code))
    return 'pending';
  const references = [
    b['request-id'],
    b.reference,
    b.request_id,
    d.reference,
    d.request_id,
    d['request-id'],
  ].filter((x) => x != null);
  if (
    references.some((x) => x !== j.ref) ||
    [b.phone, b.phoneNumber, b.beneficiary, d.phone, d.phoneNumber, d.beneficiary].some(
      (x) => x != null && P.phone(x) !== j.phone,
    ) ||
    [b.amount, d.amount].some((x) => x != null && Number(x) !== Number(j.amount))
  )
    return 'review';
  const states = [b.status, b.Status, d.status, d.Status]
    .filter((x) => x != null)
    .map((x) => String(x).trim().toLowerCase());
  const text = [b.response, b.message, b.api_response, d.response, d.message].join(' ');
  if (/pending|processing|duplicate|already|timed? ?out|queue|unknown|in progress/i.test(text))
    return 'pending';
  if (
    states.length &&
    ![102, 202, 408, 409, 429].includes(+d.code) &&
    !(Number(b.code) >= 500) &&
    !b.token &&
    !d.token &&
    states.every((x) => ['rejected', 'declined', 'failed'].includes(x)) &&
    !/success|deliver|gifted|completed|refund|revers/i.test(text) &&
    !b.success &&
    !d.success &&
    (http === 200 || [400, 401, 403, 422].includes(http))
  )
    return 'declined';
  if (
    (http !== 200 && http !== 201) ||
    v.status !== 'success' ||
    b.error ||
    d.error ||
    b.success === false ||
    d.success === false ||
    +b.code >= 400 ||
    /fail|reject|unsuccess|refund|not\b|revers|error|insufficient/i.test(text) ||
    !states.every((x) =>
      ['success', 'successful', 'completed', 'delivered', 'approved', 'done', 'ok'].includes(x),
    )
  )
    return 'pending';
  if (j.provider === 'VTU 2' || j.provider === 'VTU 3') {
    const result = P.classify(j, { http, b }, false);
    if (result.state === 'review') return 'review';
    if (result.state === 'delivered') return 'delivered';
  }
  return references.length && /gifted|delivered|completed|successful|sent/i.test(text) && states.length
    ? 'delivered'
    : 'pending';
}
async function send(j) {
  const list = routes(j.channel, j.face, j.ref, j.phone, j.network);
  if (!list.length || account(j.channel, list[0].name) !== j.provider)
    return { state: 'review', reason: 'route_changed' };
  for (const step of list) {
    await reserve(j, step.name);
    let v;
    try {
      v = await step.call();
    } catch (e) {
      if (e.shouldRefund === false || ![400, 401, 403, 422].includes(e.httpStatus || e.status))
        return { state: 'pending', reason: require('./attempt').reason(e) };
      v = { raw: e.body, http: e.httpStatus || e.status, status: 'failed' };
    }
    const state = verdict(j, v);
    if (state === 'declined') continue;
    return {
      state,
      reason:
        state === 'delivered'
          ? 'provider_confirmed'
          : state === 'review'
            ? 'evidence_mismatch'
            : 'awaiting_history',
    };
  }
  return { state: 'review', reason: 'declines_need_confirmation' };
}
module.exports = { routes, account, send, verdict };
