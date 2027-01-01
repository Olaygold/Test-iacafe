'use strict';
// Customer-first policy. Network I/O is done by the common worker before its transaction.
// Return null for other outcomes; never infer a missing sale from HTTP alone.
const { one, P, Q } = require('./core');
const R = require('./recovery');
const { canonical } = require('./gateways');
const { open, isOpen } = require('./states');
const money = R.cents;
const lower = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
const policy = 'policy:instant';
const active = (cfg) =>
  !!(cfg.verify && cfg.settle && cfg.retail_refunds && cfg.engine_services.includes(policy));
const held = (reason) => ({ state: 'review', reason });
const missed = 'customer_missing_refund';
function explicit(x, r) {
  const b = r?.b;
  if (
    r?.transport ||
    ![200, 404, 400, 422].includes(r?.http) ||
    !b ||
    typeof b !== 'object' ||
    Array.isArray(b) ||
    r.refCount > 1 ||
    (r.checkedRef && r.checkedRef !== x.ref)
  )
    return false;
  const d = b.data ?? {};
  const echoed = [
    b.reference,
    b.request_id,
    b['request-id'],
    d.reference,
    d.request_id,
    d['request-id'],
  ].includes(x.ref);
  if (typeof d !== 'object' || Array.isArray(d)) return false;
  const words = [];
  for (const v of [b, d]) {
    for (const [k, t] of Object.entries(v)) {
      if (t == null || t === '') continue;
      if (t === false && ['success', 'found', 'ok', 'delivered'].includes(k)) continue;
      if (k === 'data' && v === b) continue;
      if (['reference', 'request_id', 'request-id'].includes(k) && t === x.ref) continue;
      if (['code', 'statusCode', 'error', 'status_code'].includes(k) && (t === 404 || t === '404')) continue;
      if (
        ['Status', 'status'].includes(k) &&
        ['string', 'number'].includes(typeof t) &&
        ['error', 'failed', 'fail', 'not found', 'not_found', '404'].includes(lower(t))
      ) {
        if (/^not/.test(lower(t)) && echoed) words.push(t);
        continue;
      }
      if (
        ['message', 'error', 'response', 'api_response', 'detail', 'msg'].includes(k) &&
        typeof t === 'string'
      ) {
        words.push(t);
        continue;
      }
      return false;
    }
  }
  return (
    words.length > 0 &&
    words.every(
      (t) =>
        /^(?:transaction|order|reference|transaction reference|request id)(?: (?:was|is))? (?:not found|does not exist)[.!]?$/i.test(
          t.trim(),
        ) ||
        /^no (transaction|order) found[.!]?$/i.test(t.trim()) ||
        (/^not[ _]found$/i.test(t.trim()) && echoed),
    )
  );
}
function priorSuccess(v) {
  return [v, v?.data].some(
    (y) =>
      y &&
      (y.token ||
        y.units ||
        y.delivered ||
        y.pin ||
        y.partial ||
        /^(success|successful|delivered|completed|approved|refunded|reversed)$/i.test(
          y.Status || y.status || '',
        )),
  );
}
function generated(t) {
  const ref = t.request_id;
  if (t.type === 'airtime' && /^req_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(ref)) return true;
  const pre = t.type === 'data' ? `DATA-${t.uid}-` : `req_${t.uid}_`;
  if (!ref.startsWith(pre) || !/^\d{13}[-_][a-f\d]{6}$/i.test(ref.slice(pre.length))) return false;
  const dt = Date.parse(t.created_at) - Number(ref.slice(pre.length, pre.length + 13));
  return [0, 3600000, -3600000].some((z) => Math.abs(dt - z) < 300000);
}
async function decide(c, x, r, cfg, reason) {
  if (
    !active(cfg) ||
    !['api', 'web'].includes(x.origin) ||
    !['airtime', 'data'].includes(x.kind) ||
    !['VTU 2', 'VTU 3'].includes(x.provider) ||
    !cfg.sources.includes(x.origin) ||
    !cfg.gateways.includes(x.provider) ||
    !cfg.engine_services.includes(x.kind)
  )
    return null;
  const missing = reason === 'reference_not_found';
  if (missing ? !explicit(x, r) : reason !== 'provider_failed_verify_refund') return null;
  if (
    x.route_history?.length > 1 ||
    x.seen_success ||
    x.blocked ||
    x.refund_value != null ||
    x.late_success ||
    !x.ref ||
    !P.phone(x.phone) ||
    (r.checkedRef && r.checkedRef !== x.ref)
  )
    return held('conflicting_history');
  const api = x.origin === 'api';
  if (x.kind === 'airtime' && !(money(x.amount) > 0)) return held('order_proof_incomplete');
  if (!missing) {
    const strict = R.terminalFailure(x, r, api && x.provider === 'VTU 2');
    if (!strict) {
      if (x.provider !== 'VTU 2') return held('receipt_not_terminal');
      const why = require('./receipt').paired(x, r, money, true);
      if (why) return held(why);
    }
    if (x.kind === 'data' && (r.b.volume || r.b.data?.volume)) {
      const size = (v) =>
        lower(v)
          .replace(/\s/g, '')
          .match(/\d+(?:\.\d+)?[mg]b/)?.[0];
      if (
        !size(x.product) ||
        [r.b.volume, r.b.data?.volume].some((v) => v != null && size(v) !== size(x.product))
      )
        return held('volume_mismatch');
    }
  }
  if (
    await one(
      c,
      `SELECT 1 FROM ${R.E} WHERE check_id=$1 AND (event IN ('archive_06','failed_audit_06','delivered','matched','refunded','closed') OR reason IN ('verified_receipt','verify_delivery_details','success_only_recheck','conflicting_history','credit_already_recorded','credit_needs_reconciliation','late_success','provider_reversal','verified_terminal_failure','amount_mismatch','network_mismatch','reference_mismatch','beneficiary_mismatch','volume_mismatch','type_mismatch') OR ($2 AND reason IN ('provider_processing','provider_uncertain'))) LIMIT 1`,
      [x.id, missing],
    )
  )
    return held('conflicting_history');
  if ((await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref=$1`, [x.ref])).n !== 1)
    return held('verify_unique_order_link');
  const attempts = (
    await c.query(`SELECT * FROM ${R.A} WHERE ref=$1 ORDER BY id LIMIT 3 FOR UPDATE`, [x.ref])
  ).rows;
  const a = attempts[0];
  if (
    attempts.length > 1 ||
    (a &&
      (a.origin !== x.origin ||
        a.kind !== x.kind ||
        !(
          canonical(a.provider) === x.provider ||
          (!api && x.provider === 'VTU 3' && x.kind === 'airtime' && a.provider === 'Contract airtime')
        ) ||
        !a.finished ||
        ![
          'pending',
          'timeout',
          'connection_reset',
          'transport_error',
          'connection_refused',
          'dns_error',
          'not_found',
          'declined',
        ].includes(a.outcome) ||
        (x.amount != null && money(a.cost) !== money(x.amount)) ||
        (x.network && lower(a.network) !== lower(x.network))))
  )
    return held('purchase_log_conflict');
  const orders = (
    await c.query(
      `SELECT *,created_at BETWEEN now()-interval '30 days' AND now() AS recent FROM public.api_transactions WHERE meta_data->>'provider_request_id'=$1 LIMIT 2 FOR UPDATE`,
      [x.ref],
    )
  ).rows;
  if (orders.length !== (api ? 1 : 0)) return held('verify_unique_order_link');
  const order = orders[0],
    m = order?.meta_data || {},
    ref = api ? order.request_id : x.ref;
  if (
    api &&
    (!ref ||
      !order.recent ||
      !open(order.status) ||
      order.uid !== x.uid ||
      String(order.id) !== x.source_id ||
      order.category !== x.kind ||
      canonical(m.provider) !== x.provider ||
      R.issuedRef(x.uid, ref) !== x.ref ||
      P.phone(order.customer_id) !== P.phone(x.phone) ||
      P.phone(m.phone) !== P.phone(x.phone) ||
      lower(m.network) !== x.network ||
      !x.network ||
      /disabled|manual fulfillment/i.test(m.note || '') ||
      m.resolved_at ||
      m.refunded ||
      m.refund_reason ||
      m.refunded_amount ||
      m.partial_refund ||
      m.partial_refund_amount ||
      m.refund_amount ||
      m.fallback_chain_tried?.length > 1 ||
      m.tried_providers?.length > 1 ||
      priorSuccess(m.provider_response) ||
      /success|refund|deliver|complete/i.test(m.engine_provider_status || '') ||
      [
        m.provider_response?.['request-id'],
        m.provider_response?.data?.reference,
        m.provider_response?.data?.request_id,
      ].some((v) => v && v !== x.ref) ||
      (x.kind === 'data'
        ? !m.data_plan ||
          !m.plan_name ||
          m.plan_name !== x.product ||
          (x.amount != null && money(m.dispatch_cost) !== money(x.amount))
        : money(order.amount) !== money(x.amount)))
  )
    return held('order_proof_incomplete');
  const rows = (
    await c.query(
      `SELECT *,created_at BETWEEN now()-interval '30 days' AND now()+interval '1 hour' AS recent FROM public.transactions WHERE uid=$1 AND request_id=$2 FOR UPDATE`,
      [x.uid, ref],
    )
  ).rows;
  const t = rows[0];
  let extra = t?.extra || {};
  if (typeof extra === 'string') {
    try {
      extra = JSON.parse(extra) || {};
    } catch {
      return held('order_proof_incomplete');
    }
  }
  if (
    rows.length !== 1 ||
    !t.recent ||
    !open(t.status) ||
    t.type !== (api ? x.kind + '_api_debit' : x.kind) ||
    extra.refunded ||
    extra.partial_refund ||
    extra.auto_verify?.refunded ||
    extra.tried_providers?.length > 1 ||
    priorSuccess(extra.raw) ||
    priorSuccess(extra) ||
    extra.refund_amount ||
    extra.refunded_amount ||
    extra.refund_reason ||
    [extra.raw?.['request-id'], extra.raw?.data?.reference].some((v) => v && v !== x.ref) ||
    t.token ||
    [extra.provider_request_id, extra.providerRequestId].some((v) => v && v !== x.ref)
  )
    return held('order_proof_incomplete');
  if (
    !api &&
    (String(t.id) !== x.source_id ||
      canonical(t.provider) !== x.provider ||
      P.phone(t.phone) !== P.phone(x.phone) ||
      (t.reference && t.reference !== ref) ||
      (!a && !generated(t)) ||
      (x.kind === 'airtime'
        ? lower(t.service_id) !== x.network || money(t.amount) !== money(x.amount)
        : t.product !== x.product))
  )
    return held('order_proof_incomplete');
  if (!a && !api && t.transaction_ref && t.transaction_ref !== ref) return held('verify_unique_order_link');
  if (
    (await require('./backlog').credit(c, x)) ||
    (await one(c, `SELECT 1 FROM public.transactions WHERE request_id=$1 AND id<>$2 LIMIT 1`, [
      x.ref,
      t.id,
    ])) ||
    (await one(c, `SELECT 1 FROM cafe_ops.gift_claims_v4 WHERE request_id IN ($1,$2)`, [ref, x.ref]))
  )
    return held('credit_needs_reconciliation');
  if (!(await R.postReturn(c, x, t, order, ref, true, missing))) return held('debit_amount_not_verified');
  return { state: 'refunded', reason: missing ? missed : 'verified_terminal_failure' };
}
// Queue stale reviews once on activation; no stored status is used as authority to post.
async function enable(c, cfg, actor) {
  const updated = await one(
    c,
    `UPDATE cafe_ops.dispatch_config SET verify=true,settle=true,retail_refunds=true,engine_services=ARRAY(SELECT DISTINCT s FROM unnest(engine_services||ARRAY['airtime','data','policy:instant','policy:direct','policy:247-terminal','policy:fast-terminal']) s),revision=revision+1,scan_at=NULL WHERE singleton RETURNING *`,
  );
  const res = await c.query(
    `WITH picks AS (SELECT q.id FROM ${Q} q WHERE q.origin=ANY($1::text[]) AND q.provider=ANY($2::text[]) AND q.provider IN ('VTU 2','VTU 3') AND q.kind IN ('airtime','data') AND q.state IN ('pending','waiting','review','matched') AND q.lease IS NULL AND q.refund_value IS NULL AND q.late_success IS NULL AND NOT q.blocked AND ((q.origin='web' AND EXISTS(SELECT FROM transactions t WHERE t.id::text=q.source_id AND t.request_id=q.ref AND t.uid=q.uid AND t.created_at>now()-interval '30 days' AND ${isOpen('t.status')})) OR (q.origin='api' AND EXISTS(SELECT FROM api_transactions a WHERE a.id::text=q.source_id AND a.uid=q.uid AND a.meta_data->>'provider_request_id'=q.ref AND a.created_at>now()-interval '30 days' AND ${isOpen('a.status')}))) FOR UPDATE OF q SKIP LOCKED) UPDATE ${Q} q SET state='waiting',due=now() FROM picks WHERE q.id=picks.id`,
    [updated.sources, updated.gateways],
  );
  await require('./core').log(
    c,
    'settlement',
    'instant_enabled',
    'Customer-first missing order credits enabled',
    actor,
  );
  return { queued: res.rowCount };
}
// A queued order can close between scanning and lease acquisition. Skip its history call.
async function stillOpen(c, x) {
  const api = x.origin === 'api';
  const t = await one(
    c,
    api
      ? `SELECT meta_data->>'provider' provider FROM public.api_transactions WHERE id=$1 AND uid=$2 AND category=$3 AND coalesce(meta_data->>'note','') NOT ILIKE '%disabled%' AND meta_data->>'provider_request_id'=$4 AND ${isOpen('status')}`
      : `SELECT provider FROM public.transactions WHERE id=$1 AND uid=$2 AND type=$3 AND request_id=$4 AND ${isOpen('status')}`,
    [x.source_id, x.uid, x.kind, x.ref],
  );
  return !!t && canonical(t.provider) === x.provider;
}
module.exports = { stillOpen, active, decide, enable, explicit };
