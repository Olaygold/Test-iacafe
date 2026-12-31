'use strict';
// 04.1: proof of delivery only. Never authorize a credit or submit a sale.
const { one, Q, P } = require('./core');
const { open, isOpen } = require('./states');
const { canonical } = require('./gateways');
const R = require('./recovery');
const str = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
const size = (v) =>
  str(v)
    .replace(/\s/g, '')
    .match(/\d+(?:\.\d+)?[gm]b/)?.[0];
const positive = (v) => ['successful', 'success', 'completed', 'delivered', 'approved'].includes(str(v));
function eligible(x) {
  return (
    (x.provider === 'VTU 2' && x.kind === 'data' && ['web', 'api'].includes(x.origin)) ||
    (x.provider === 'VTU 3' && x.kind === 'airtime' && ['api', 'web'].includes(x.origin))
  );
}
function candidate(x, r) {
  if (!eligible(x) || r?.http !== 200 || !x.ref || !P.phone(x.phone)) return false;
  const b = r.b,
    d = b?.data || {},
    fast = x.provider === 'VTU 3';
  if (
    str(b?.status) !== 'success' ||
    (fast ? d.reference : b['request-id']) !== x.ref ||
    !positive(fast ? d.status : (b.Status ?? d.status ?? d.Status))
  )
    return false;
  if (
    [b, d].some(
      (v) =>
        v.partial ||
        v.pin ||
        v.units ||
        v.token ||
        v.refunded ||
        v.reversed ||
        v.error ||
        v.success === false ||
        +v.code >= 400,
    )
  )
    return false;
  if (
    [
      b.phone,
      b.phoneNumber,
      b.beneficiary,
      b.customer_id,
      d.phone,
      d.phoneNumber,
      d.beneficiary,
      d.customer_id,
    ].some((v) => v != null && P.phone(v) !== P.phone(x.phone))
  )
    return false;
  const prices = [b.amount, d.amount].filter((v) => v != null);
  if (
    prices.some((v) => !/^\d+(?:\.\d+)?$/.test(String(v).trim()) || !(Number(v) > 0)) ||
    new Set(prices.map(Number)).size > 1
  )
    return false;
  if ([b.Status, d.status, d.Status].some((v) => v != null && !positive(v))) return false;
  if (fast) {
    // 2FAST supplies a generic volume column on airtime receipts. Never accept a data product as airtime.
    if (!x.network || !d.beneficiary || !prices.length || !Number(x.amount)) return false;
    if (
      [b.volume, d.volume].some(
        (v) =>
          v != null &&
          !/^(?:[0-9]+(?:\.[0-9]+)?|0+(?:\.0+)?\s*[gm]b|n\/a|none|null|airtime|vtu|-|)$/i.test(
            String(v).trim(),
          ),
      ) ||
      [b.type, d.type].some((t) => t != null && /data|bundle|gifting|sme|cable|electric/i.test(t))
    )
      return false;
  } else {
    for (const value of [b.volume, d.volume])
      if (size(value) && size(x.product) && size(value) !== size(x.product)) return false;
  }
  // Re-run the full status, contradiction, network and reference checks without
  // comparing the supplier's price to a catalogue price or interpreting airtime volume as data.
  const receipt = fast ? { ...r, b: { ...b, volume: null, data: { ...d, volume: null } } } : r;
  return R.history({ ...x, amount: null }, receipt).state === 'delivered';
}
const k = (v) => (v == null || String(v).trim() === '' ? NaN : Math.round(Number(v) * 100));
const debit = (row, value) =>
  value > 0 && Number.isSafeInteger(value) && k(row.balance_before) - k(row.balance_after) === value;
const hard = [
  'reference_mismatch',
  'beneficiary_mismatch',
  'network_mismatch',
  'type_mismatch',
  'volume_mismatch',
  'conflicting_history',
  'check_private_delivery',
  'credit_needs_reconciliation',
  'credit_already_recorded',
  'late_success',
  'provider_reversal',
  'verified_terminal_failure',
];
function fastPrice(x, r, attempts, paid) {
  const face = k(x.amount),
    price = k(r.b.data.amount ?? r.b.amount),
    a = attempts[0];
  if (!(face > 0 && price > 0 && paid > 0 && paid <= face && price <= face)) return false;
  if (price === face || price === paid) return true;
  // 2FAST can report wholesale cost, not the face value or developer debit.
  // Require the independently persisted face, network and exactly one attempt.
  return (
    price * 100 >= face * 80 &&
    attempts.length === 1 &&
    k(a.cost) === face &&
    str(a.network) === str(x.network) &&
    ['pending', 'timeout', 'success', 'connection_reset'].includes(a.outcome)
  );
}
async function bound(c, x, r) {
  if (!candidate(x, r)) return false;
  // Transient only: expose the failed check, not the receipt, in the timeline.
  x.bindingIssue = 'verify_prior_history';
  if (x.late_success || x.refund_value != null) return false;
  const events = (await c.query(`SELECT DISTINCT reason FROM ${R.E} WHERE check_id=$1`, [x.id])).rows;
  if (events.some((e) => hard.includes(e.reason))) return false;
  if (x.blocked && !events.some((e) => ['unexpected_volume', 'amount_mismatch'].includes(e.reason)))
    return false;
  if ((await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref=$1`, [x.ref])).n !== 1) return false;
  if (await one(c, `SELECT 1 FROM cafe_ops.engine_returns_v3 WHERE ref=$1 OR check_id=$2`, [x.ref, x.id]))
    return false;
  x.bindingIssue = 'verify_airtime_purchase_log';
  const attempts = (await c.query(`SELECT * FROM ${R.A} WHERE ref=$1 LIMIT 2`, [x.ref])).rows;
  if (
    attempts.length > 1 ||
    attempts.some(
      (a) =>
        a.origin !== x.origin ||
        a.kind !== x.kind ||
        (canonical(a.provider) !== x.provider &&
          !(
            x.origin === 'web' &&
            x.kind === 'airtime' &&
            x.provider === 'VTU 3' &&
            a.provider === 'Contract airtime'
          )) ||
        !a.finished ||
        a.outcome === 'declined',
    )
  )
    return false;
  x.bindingIssue = 'verify_airtime_order_metadata';
  const orders = (
    await c.query(
      `SELECT * FROM api_transactions WHERE meta_data->>'provider_request_id'=$1 LIMIT 2 FOR UPDATE`,
      [x.ref],
    )
  ).rows;
  let ref = x.ref,
    paid;
  if (x.origin === 'api') {
    const a = orders[0],
      m = a?.meta_data || {};
    if (
      orders.length !== 1 ||
      String(a.id) !== String(x.source_id) ||
      a.uid !== x.uid ||
      !open(a.status) ||
      a.category !== x.kind ||
      canonical(m.provider) !== x.provider ||
      P.phone(a.customer_id) !== P.phone(x.phone) ||
      m.partial_refund ||
      m.refunded ||
      m.refunded_amount ||
      m.refund_amount ||
      m.refund_reason ||
      m.fallback_chain_tried?.length > 1
    )
      return false;
    x.bindingIssue = 'verify_airtime_generated_reference';
    ref = a.request_id;
    paid = k(a.amount_charged);
    if (!ref || R.issuedRef(a.uid, ref) !== x.ref) return false;
    x.bindingIssue = 'verify_airtime_original_charge';
    if (k(a.initial_balance) - k(a.final_balance) !== paid) return false;
    x.bindingIssue = 'verify_airtime_face_and_provider_price';
    if (x.kind === 'airtime' && (k(a.amount) !== k(x.amount) || !fastPrice(x, r, attempts, paid)))
      return false;
    if (x.kind === 'data' && x.product && m.plan_name && x.product !== m.plan_name) return false;
  } else if (orders.length) return false;
  x.bindingIssue = 'verify_airtime_wallet_record';
  const ledger = (
    await c.query(`SELECT * FROM transactions WHERE uid=$1 AND request_id IN ($2,$3) FOR UPDATE`, [
      x.uid,
      ref,
      'ia3_return_' + x.id,
    ])
  ).rows;
  const t = ledger[0];
  if (
    ledger.length !== 1 ||
    t.request_id !== ref ||
    !open(t.status) ||
    t.token ||
    t.extra?.refunded ||
    t.extra?.auto_verify?.refunded ||
    t.extra?.partial_refund
  )
    return false;
  if (x.origin === 'web' && x.kind === 'airtime' && x.provider === 'VTU 3') {
    x.bindingIssue = 'verify_website_airtime_reference_or_charge';
    const value = k(t.amount_charged);
    return (
      String(t.id) === String(x.source_id) &&
      t.type === 'airtime' &&
      t.provider === x.provider &&
      P.phone(t.phone) === P.phone(x.phone) &&
      str(t.service_id) === str(x.network) &&
      k(t.amount) === k(x.amount) &&
      debit(t, value) &&
      fastPrice(x, r, attempts, value) &&
      !(t.extra?.tried_providers?.length > 1) &&
      [t.reference, t.extra?.provider_request_id, t.extra?.providerRequestId].every((v) => !v || v === x.ref)
    );
  }
  if (x.origin === 'api') return t.type === x.kind + '_api_debit' && k(t.amount) === paid && debit(t, paid);
  if (
    String(t.id) !== String(x.source_id) ||
    t.provider !== x.provider ||
    t.type !== 'data' ||
    P.phone(t.phone) !== P.phone(x.phone) ||
    !debit(t, k(t.amount)) ||
    t.product !== x.product
  )
    return false;
  if (t.customer_id && P.phone(t.customer_id) !== P.phone(x.phone)) return false;
  if (t.transaction_ref && t.transaction_ref !== ref) return false;
  const prefix = `DATA-${t.uid}-`;
  if (!ref.startsWith(prefix) || !/^\d{13}-[a-f0-9]{6}$/i.test(ref.slice(prefix.length))) return false;
  // Verify the website ID's embedded checkout time (UTC or Lagos timestamp without zone).
  const diff = new Date(t.created_at).getTime() - Number(ref.slice(prefix.length, prefix.length + 13));
  return [-3600000, 0, 3600000].some((z) => Math.abs(diff - z) < 300000);
}
async function revisit(pool, cfg) {
  if (!cfg.settle || !cfg.verify) return;
  // Revisit 04.1 holds once. Never reset success, credit or conflict flags.
  await pool.query(
    `WITH picked AS (
    SELECT q.id FROM ${Q} q JOIN public.api_transactions a ON a.id::text=q.source_id AND a.uid=q.uid AND a.category=q.kind AND a.meta_data->>'provider_request_id'=q.ref
    WHERE q.origin='api' AND q.origin=ANY($1::text[]) AND q.provider=ANY($2::text[]) AND q.kind=ANY($3::text[]) AND ${isOpen('a.status')} AND q.state IN ('pending','review') AND q.lease IS NULL AND q.refund_value IS NULL AND q.late_success IS NULL AND NOT q.seen_success
    AND ((q.provider='VTU 3' AND q.kind='airtime' AND q.reason IN ('unexpected_volume','amount_mismatch')) OR (q.provider='VTU 2' AND q.kind='data' AND q.amount IS NULL AND NOT q.blocked AND q.reason IN ('provider_failed_verify_refund','provider_failed_server_error_verify_refund','check_credentials','provider_uncertain','checks_exhausted')))
    AND NOT EXISTS(SELECT 1 FROM ${R.E} e WHERE e.check_id=q.id AND (e.event='history_recheck_042' OR e.reason=ANY($4::text[]))) ORDER BY q.id LIMIT 100 FOR UPDATE OF q SKIP LOCKED),
    moved AS (UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picked WHERE q.id=picked.id RETURNING q.id)
    INSERT INTO ${R.E}(check_id,event,reason,attempt) SELECT id,'history_recheck_042','fresh_history_requested',0 FROM moved`,
    [cfg.sources, cfg.gateways, cfg.engine_services, hard],
  );
  await pool.query(
    `WITH picked AS (
 SELECT q.id,q.state AS prior_state FROM ${Q} q WHERE q.origin=ANY($1::text[]) AND q.provider=ANY($2::text[]) AND q.kind=ANY($3::text[])
 AND ((q.origin IN ('web','api') AND q.kind='data' AND q.provider='VTU 2') OR (q.origin='api' AND q.kind='airtime' AND q.provider='VTU 3'))
 AND q.state IN ('matched','review','pending') AND (q.reason IN ('unexpected_volume','amount_mismatch','verify_delivery_details','verified_receipt','verification_only','unrecognised_provider_status') OR (q.reason='checks_exhausted' AND EXISTS(SELECT 1 FROM ${R.E} prior WHERE prior.check_id=q.id AND prior.reason='unrecognised_provider_status')))
 AND q.lease IS NULL AND q.late_success IS NULL AND q.refund_value IS NULL
 AND NOT EXISTS(SELECT 1 FROM ${R.E} e WHERE e.check_id=q.id AND (e.event IN ('receipt_recheck_041','history_recheck_042') OR e.reason=ANY($4::text[])))
 AND ((q.origin='web' AND EXISTS(SELECT 1 FROM transactions t WHERE t.id::text=q.source_id AND t.uid=q.uid AND t.request_id=q.ref AND ${isOpen('t.status')})) OR (q.origin='api' AND EXISTS(SELECT 1 FROM api_transactions a WHERE a.id::text=q.source_id AND a.uid=q.uid AND a.meta_data->>'provider_request_id'=q.ref AND ${isOpen('a.status')})))
 ORDER BY q.id LIMIT 100 FOR UPDATE OF q SKIP LOCKED),
 moved AS (UPDATE ${Q} q SET state='waiting',due=now(),tries=0 FROM picked WHERE q.id=picked.id RETURNING q.id,picked.prior_state)
 INSERT INTO ${R.E}(check_id,event,reason,attempt) SELECT id,'receipt_recheck_041',CASE WHEN prior_state='pending' THEN 'fresh_history_requested' ELSE 'success_only_recheck' END,0 FROM moved`,
    [cfg.sources, cfg.gateways, cfg.engine_services, hard],
  );
}
module.exports = { candidate, bound, revisit };
