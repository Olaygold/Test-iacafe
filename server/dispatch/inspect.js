'use strict';
const { pool, one, Q, C, conf, tx, need, wrap, log } = require('./core');
const AirHistory = require('./airtime-history');
const R = require('./recovery');
function safe(v) {
  const s = String(v ?? '')
    .toLowerCase()
    .trim();
  return !s
    ? 'absent'
    : /^(success|successful|completed|delivered|approved|pending|processing|queued|failed|fail|error|refunded|refund|reversed|declined|rejected|cancelled)$/.test(
          s,
        )
      ? s
      : 'other';
}
function describe(x, r) {
  const b = r.b || {},
    d = b.data || {};
  const refs = [
    b.reference,
    b['request-id'],
    b.request_id,
    d.reference,
    d['request-id'],
    d.request_id,
  ].filter((v) => v != null);
  const result = R.history(x, r);
  return {
    http: Number(r.http) || null,
    ...(result.reason === 'provider_uncertain' ? { caution: require('./receipt').caution(b) } : {}),
    envelope: safe(b.status),
    order: safe(d.status ?? d.Status ?? b.Status),
    reference: !refs.length ? 'absent' : refs.every((v) => v === x.ref) ? 'matched' : 'mismatch',
    decision: require('./confirmation').candidate(x, r)
      ? 'provider_success_checking_local_order'
      : result.reason,
  };
}
async function ledger(x, client = pool) {
  if (x.origin !== 'api' || !['data', 'airtime', 'cable', 'betting'].includes(x.kind)) return null;
  return one(
    client,
    `SELECT count(t.id) FILTER(WHERE t.type=a.category||'_api_debit')::int debits,count(t.id) FILTER(WHERE t.type=a.category||'_api_credit')::int credits,coalesce(bool_and(t.amount=a.amount_charged AND t.balance_before IS NOT NULL AND t.balance_after IS NOT NULL AND t.balance_after::numeric-t.balance_before::numeric=t.amount AND t.amount>0 AND lower(t.status) IN ('refunded-api','success','completed-api')) FILTER(WHERE t.type=a.category||'_api_credit'),false) AS consistent FROM public.api_transactions a LEFT JOIN public.transactions t ON t.uid=a.uid AND (t.request_id=a.request_id OR t.request_id=$4) WHERE a.id=$1 AND a.uid=$2 AND a.meta_data->>'provider_request_id'=$3 AND a.category=$5 GROUP BY a.id`,
    [x.source_id, x.uid, x.ref, 'ia3_return_' + x.id, x.kind],
  );
}
function install(admin, limit) {
  admin.post(
    '/inspect',
    limit,
    wrap(async (req) => {
      const id = String(req.body?.id || '');
      need(/^\d{1,18}$/.test(id), 'Invalid order.');
      const x = await tx(async (c) => {
        const cfg = await conf(c, 'FOR UPDATE'),
          job = await one(c, `SELECT * FROM ${Q} WHERE id=$1`, [id]);
        need(
          job && ['VTU 2', 'VTU 3', '247 PIN'].includes(job.provider),
          'No supported history lookup.',
          409,
        );
        need(
          require('./gateways').credential(job.provider).value,
          'Check provider credentials in Settings.',
          409,
        );
        need(!['checking', 'sending'].includes(job.state), 'Worker busy. Try later.', 409);
        need(
          !cfg.cooldown?.[job.provider] || Date.parse(cfg.cooldown[job.provider]) <= Date.now(),
          'Provider rate limit. Try shortly.',
          429,
        );
        await c.query(
          `UPDATE ${C} SET cooldown=cooldown||jsonb_build_object($1::text,now()+greatest(10,pace)*interval '1 second') WHERE singleton`,
          [job.provider],
        );
        await log(c, job.ref, 'history_preview', 'No settlement', req.session.admin.email || 'admin');
        return job;
      });
      const r = await AirHistory.lookup(x);
      const receipt = describe(AirHistory.target(x, r), r);
      if (AirHistory.supports(x)) {
        const proof = await tx((c) => AirHistory.confirm(c, x, r));
        receipt.lookup =
          (r.checkedRef && r.checkedRef !== x.ref ? 'stored provider reference' : 'original request ID') +
          (r.orig404
            ? ' · Contract submission and history both returned not found. Check the original contract.'
            : '');
        receipt.decision = proof?.ok
          ? 'matched_delivery_ready_for_worker'
          : proof?.reason || AirHistory.classify(x, r).reason;
      }
      return { receipt, ledger: await ledger(x) };
    }),
  );
}
module.exports = { describe, install, ledger };
