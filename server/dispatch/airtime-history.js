'use strict';
// Read-only provider I/O. The queue retains the local request ID. A provider alias
// is never allowed to become the key of an UPDATE, a new sale or a refund.
const { pool, one, P, Q } = require('./core');
const { open, isOpen } = require('./states');
const { canonical } = require('./gateways');
const R = require('./recovery');
const supports = (x) =>
  x.kind === 'airtime' && ['web', 'gift'].includes(x.origin) && ['VTU 2', 'VTU 3'].includes(x.provider);
function extra(t) {
  try {
    return (typeof t.extra === 'string' ? JSON.parse(t.extra) : t.extra) || {};
  } catch {
    return {};
  }
}
function references(t) {
  const e = extra(t);
  const values = [e.provider_request_id, e.providerRequestId, t.reference, t.request_id];
  return [
    ...new Set(
      values.filter(
        (v) =>
          typeof v === 'string' &&
          /^[-A-Za-z0-9_.:]{4,100}$/.test(v) &&
          !['null', 'undefined', 'none'].includes(v.toLowerCase()),
      ),
    ),
  ];
}
async function lookup(x) {
  if (!supports(x) || x.origin !== 'web' || x.state === 'refunded') return R.lookup(x);
  const t = await one(
    pool,
    `SELECT * FROM public.transactions WHERE id=$1 AND uid=$2 AND type='airtime' AND request_id=$3`,
    [x.source_id, x.uid, x.ref],
  );
  if (
    t &&
    String(t.status).toLowerCase() === 'failed' &&
    canonical(t.provider) === x.provider &&
    (await one(pool, `SELECT 1 FROM ${R.E} WHERE check_id=$1 AND event='failed_audit_06'`, [x.id]))
  )
    return R.lookup(x);
  if (!t || !open(t.status) || canonical(t.provider) !== x.provider)
    return { transport: 'order_binding_changed', http: 0 };
  const refs = references(t);
  if (!refs.length) return { transport: 'unsupported_reference', http: 0 };
  // One request per lease. Only a missing receipt moves to another *stored*
  // reference, never to an arbitrary provider or a different customer ID.
  const used = refs[(x.misses || 0) % refs.length];
  const result = await R.lookup({ ...x, ref: used });
  const orig404 =
    result.http === 404 &&
    x.provider === 'VTU 3' &&
    !!(await one(
      pool,
      `SELECT 1 FROM ${R.A} WHERE origin='web' AND ref=$1 AND kind='airtime' AND provider='Contract airtime' AND outcome='not_found'`,
      [x.ref],
    ));
  return { ...result, checkedRef: used, refCount: refs.length, orig404 };
}
const target = (x, r) => (r.checkedRef ? { ...x, ref: r.checkedRef } : x);
function classify(x, r) {
  if (r.transport === 'order_binding_changed') return { state: 'review', reason: r.transport };
  const d = R.history(target(x, r), r);
  if (
    r.checkedRef &&
    r.checkedRef !== x.ref &&
    (d.state === 'reversed' || d.reason.startsWith('provider_failed_'))
  )
    return { state: 'review', reason: 'alternate_reference_failure_check_original' };
  return d;
}
const norm = (v) =>
  String(v ?? '')
    .toLowerCase()
    .trim();
const money = (v) => (/^\d{1,12}(?:\.\d{1,2}0*)?$/.test(norm(v)) ? Math.round(Number(v) * 100) : NaN);
const stop = (reason) => ({ ok: false, reason });
function giftID(x) {
  if (!x.ref.startsWith(x.uid + '_')) return false;
  const suffix = x.ref.slice(x.uid.length + 1);
  return x.uid.length <= 24 ? /^\d{13}_[a-f0-9]{11,16}$/.test(suffix) : /^[a-f0-9]{11,16}$/.test(suffix);
}
async function confirm(c, x, r) {
  const test = target(x, r),
    b = r?.b || {},
    d = b.data || {};
  if (!require('./confirmation').candidate(test, r)) return null;
  const price = money(d.amount ?? b.amount),
    face = money(x.amount);
  if (!(face > 0 && price > 0 && price <= face && price * 100 >= face * 80))
    return stop('verify_supplier_price');
  const observed = [
    b.face_value,
    b.airtime_amount,
    d.face_value,
    d.airtime_amount,
    b.denomination,
    d.denomination,
  ].filter((v) => v != null);
  if (observed.some((v) => money(v) !== face)) return stop('airtime_denomination_differs');
  const who = [
    b.phone,
    b.phoneNumber,
    b.phone_number,
    b.beneficiary,
    b.customer_id,
    d.phone,
    d.phoneNumber,
    d.phone_number,
    d.beneficiary,
    d.customer_id,
  ].filter((v) => v != null);
  if (who.some((v) => P.phone(v) !== P.phone(x.phone))) return stop('beneficiary_mismatch');
  const network = norm(x.network),
    id = P.nets.indexOf(network);
  if (
    id < 1 ||
    [b.network, d.network, b.networkId, d.networkId].some(
      (v) =>
        v != null && ![network, String(x.provider === 'VTU 3' ? [0, 1, 3, 4, 2][id] : id)].includes(norm(v)),
    )
  )
    return stop('network_mismatch');
  if (x.refund_value != null || x.late_success) return stop('credit_needs_reconciliation');
  const events = (await c.query(`SELECT DISTINCT reason FROM ${R.E} WHERE check_id=$1`, [x.id])).rows.map(
    (e) => e.reason,
  );
  if (
    events.some((v) =>
      [
        'reference_mismatch',
        'beneficiary_mismatch',
        'type_mismatch',
        'network_mismatch',
        'conflicting_history',
        'volume_mismatch',
        'credit_already_recorded',
        'credit_needs_reconciliation',
        'verified_terminal_failure',
        'provider_reversal',
        'late_success',
        'check_private_delivery',
      ].includes(v),
    ) ||
    (x.blocked && !events.some((v) => ['amount_mismatch', 'unexpected_volume'].includes(v)))
  )
    return stop('verify_prior_history');
  if (
    (await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref IN ($1,$2)`, [x.ref, test.ref])).n !== 1 ||
    (await one(c, `SELECT 1 FROM cafe_ops.engine_returns_v3 WHERE ref IN ($1,$2) OR check_id=$3`, [
      x.ref,
      test.ref,
      x.id,
    ])) ||
    (await one(
      c,
      `SELECT 1 FROM public.api_transactions WHERE meta_data->>'provider_request_id' IN ($1,$2) LIMIT 1`,
      [x.ref, test.ref],
    ))
  )
    return stop('verify_unique_order_link');
  if (x.origin === 'gift') {
    const gifts = (
      await c.query(
        `SELECT j.entry_id,j.kobo,e.phone,q.face_value,q.network,q.channel,q.attempts,to_jsonb(q)->'events' AS trail FROM cafe_ops.gift_claims_v4 j JOIN cafe_ops.gift_reserves_v4 g ON g.code=j.code JOIN cafe_ops.entries e ON e.id=j.entry_id JOIN cafe_ops.gift_air_queue_v5 q ON q.entry_id=j.entry_id WHERE j.entry_id::text=$1 AND j.request_id=$2 AND j.provider=$3 AND j.stage='sending' AND e.state='checking' AND g.host_uid=$4 AND q.state='held' AND q.attempts BETWEEN 1 AND 3 FOR UPDATE OF j,q,e`,
        [x.source_id, x.ref, x.provider, x.uid],
      )
    ).rows;
    const g = gifts[0];
    if (
      gifts.length !== 1 ||
      P.phone(g.phone) !== P.phone(x.phone) ||
      money(g.face_value) !== face ||
      norm(g.network) !== network ||
      !(Number(g.kobo) > 0) ||
      !(x.provider === 'VTU 2' ? g.channel === 'vtu2' : ['legacy', 'fast'].includes(g.channel))
    )
      return stop('verify_giveaway_claim');
    if (Number(g.attempts) > 1) {
      // A fallback is eligible only when every earlier dispatch is documented
      // as a definite pre-delivery rejection and the held provider is the last.
      const trail = g.trail;
      if (
        !Array.isArray(trail) ||
        trail.length !== Number(g.attempts) ||
        trail.at(-1)?.channel !== g.channel ||
        trail.at(-1)?.kind !== 'pending' ||
        trail
          .slice(0, -1)
          .some(
            (a, i) =>
              a.attempts !== i + 1 ||
              a.kind !== 'retry' ||
              ![
                'gateway_function_missing',
                'connection_not_established',
                'authentication_rejected',
                'provider_rejected',
                'confirmed_not_delivered',
              ].includes(a.reason),
          )
      )
        return stop('verify_giveaway_attempts');
    }
    if (!who.length && !giftID(x)) return stop('verify_giveaway_reference');
    if (await one(c, `SELECT 1 FROM public.transactions WHERE request_id=$1 LIMIT 1`, [x.ref]))
      return stop('verify_unique_order_link');
    return { ok: true };
  }
  const rows = (
    await c.query(`SELECT * FROM public.transactions WHERE request_id IN ($1,$2,$3) FOR UPDATE`, [
      x.ref,
      test.ref,
      'ia3_return_' + x.id,
    ])
  ).rows;
  const t = rows[0];
  if (
    rows.length !== 1 ||
    t.uid !== x.uid ||
    String(t.id) !== String(x.source_id) ||
    t.request_id !== x.ref ||
    !references(t).includes(test.ref) ||
    !open(t.status) ||
    t.type !== 'airtime' ||
    t.provider !== x.provider
  )
    return stop('verify_website_order_link');
  const e = extra(t);
  if (
    t.token ||
    e.refunded ||
    e.partial_refund ||
    e.auto_verify?.refunded ||
    (await one(c, 'SELECT 1 FROM cafe_ops.gift_claims_v4 WHERE request_id IN ($1,$2)', [x.ref, test.ref]))
  )
    return stop('credit_needs_reconciliation');
  if (P.phone(t.phone) !== P.phone(x.phone) || norm(t.service_id) !== network || money(t.amount) !== face)
    return stop('verify_website_order_details');
  const debit = money(t.balance_before) - money(t.balance_after);
  if (!(debit > 0 && debit <= face) || debit !== money(t.amount_charged))
    return stop('debit_amount_not_verified');
  const journal = (await c.query(`SELECT * FROM ${R.A} WHERE ref=$1 LIMIT 4`, [x.ref])).rows;
  const original = journal.filter(
    (a) =>
      a.origin === 'web' &&
      a.kind === 'airtime' &&
      (canonical(a.provider) === x.provider || (x.provider === 'VTU 3' && a.provider === 'Contract airtime')),
  );
  if (
    journal.length &&
    (original.length !== 1 ||
      !original[0].finished ||
      money(original[0].cost) !== face ||
      norm(original[0].network) !== network ||
      journal.some(
        (a) => a !== original[0] && !['declined', 'connection_refused', 'dns_error'].includes(a.outcome),
      ))
  )
    return stop('verify_airtime_purchase_log');
  if (!who.length) return stop('beneficiary_missing');
  return { ok: true };
}
async function revisit(cfg) {
  if (!cfg.verify || !cfg.settle) return;
  // Do not grant new refund authority. Only one automatic replay per held order.
  await pool.query(
    `WITH picks AS (SELECT q.id FROM ${Q} q WHERE q.origin IN ('web','gift') AND q.origin=ANY($1::text[]) AND q.kind='airtime' AND q.kind=ANY($2::text[]) AND q.provider IN ('VTU 2','VTU 3') AND q.provider=ANY($3::text[]) AND q.lease IS NULL AND q.checked<now()-interval '60 seconds' AND q.state IN ('review','matched') AND q.reason IN ('verify_airtime_receipt_fields','unexpected_volume','amount_mismatch','verify_website_airtime_reference_or_charge','verify_delivery_details','reference_not_found','not_found_review','checks_exhausted','verification_only') AND q.refund_value IS NULL AND q.late_success IS NULL AND NOT EXISTS (SELECT 1 FROM ${R.E} e WHERE e.check_id=q.id AND (e.event='history_review_05' OR e.reason IN ('conflicting_history','credit_already_recorded','credit_needs_reconciliation','provider_reversal','verified_terminal_failure'))) AND ((q.origin='web' AND EXISTS(SELECT 1 FROM transactions t WHERE t.id::text=q.source_id AND t.uid=q.uid AND t.request_id=q.ref AND ${isOpen('t.status')})) OR (q.origin='gift' AND EXISTS(SELECT 1 FROM cafe_ops.gift_claims_v4 g WHERE g.entry_id::text=q.source_id AND g.request_id=q.ref AND g.stage='sending'))) ORDER BY q.id LIMIT 100 FOR UPDATE OF q SKIP LOCKED), moved AS (UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picks WHERE q.id=picks.id RETURNING q.id) INSERT INTO ${R.E}(check_id,event,reason,attempt) SELECT id,'history_review_05','fresh_history_requested',0 FROM moved`,
    [cfg.sources, cfg.engine_services, cfg.gateways],
  );
}
module.exports = { supports, lookup, target, classify, confirm, revisit };
