'use strict';
const { pool, Q, one } = require('./core');
const { isOpen } = require('./states');
const { E } = require('./recovery');
// Reuse exactly the active scanner's mapping, with a separate lower priority lane.
// Only internal constant SQL is passed here. Never manufacture an upstream ID.
async function enrol(origin, old, cfg) {
  if (!cfg.sources.includes(origin)) return;
  const web = origin === 'web';
  await pool.query(
    `WITH source(sid,uid,ref,provider,kind,phone,network,amount,product) AS (${old}),
 added AS (INSERT INTO ${Q}(origin,source_id,uid,ref,provider,kind,phone,network,amount,product,due)
 SELECT $1,a.*,now() FROM source a WHERE a.kind IN ('data','airtime') AND a.provider=ANY($2::text[]) AND a.kind=ANY($3::text[])
 AND length(trim(a.ref)) BETWEEN 1 AND 150 AND a.ref=trim(a.ref) AND a.uid IS NOT NULL AND nullif(trim(a.phone),'') IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM ${Q} q WHERE q.origin=$1 AND q.source_id=a.sid)
 AND ${
   web
     ? `EXISTS(SELECT FROM public.transactions t WHERE t.id::text=a.sid AND t.balance_before::numeric>t.balance_after::numeric AND t.request_id=a.ref AND t.uid=a.uid)`
     : `EXISTS(SELECT FROM public.api_transactions b JOIN public.transactions t ON t.uid=b.uid AND t.request_id=b.request_id AND t.type=b.category||'_api_debit' WHERE b.id::text=a.sid AND b.amount_charged>0  AND t.amount=b.amount_charged AND t.balance_before::numeric-t.balance_after::numeric=t.amount AND ${isOpen('t.status')} AND NOT (coalesce(b.meta_data,'{}'::jsonb) ?| ARRAY['refunded_amount','refund_reason','partial_refund_amount']))`
 }
 ORDER BY a.sid::bigint DESC LIMIT 100 ON CONFLICT DO NOTHING RETURNING id)
 INSERT INTO ${E}(check_id,event,reason,attempt) SELECT id,'archive_06','historical_lookup',0 FROM added`,
    [origin, cfg.gateways, cfg.engine_services],
  );
}
async function credit(c, x) {
  const original =
    x.origin === 'api'
      ? (
          await one(c, 'SELECT request_id FROM public.api_transactions WHERE id=$1 AND uid=$2', [
            x.source_id,
            x.uid,
          ])
        )?.request_id
      : x.ref;
  if (!original) return true;
  return !!(await one(
    c,
    `SELECT 1 FROM public.transactions t WHERE t.uid=$1 AND (t.request_id=ANY($2::text[]) OR t.transaction_ref=ANY($2::text[])) AND (t.type ~* '(credit|refund|return)' OR t.balance_after::numeric>t.balance_before::numeric) LIMIT 1`,
    [x.uid, [original, x.ref, 'ia3_return_' + x.id]],
  ));
}
// One catch-up per parked order. Do not erase financial flags or a pending second observation.
async function revisit(cfg) {
  if (!cfg.verify || !cfg.settle) return;
  await pool.query(
    `WITH picked AS (SELECT q.id FROM ${Q} q WHERE q.origin=ANY($1::text[]) AND q.provider=ANY($2::text[]) AND q.kind=ANY($3::text[])
 AND q.lease IS NULL AND (q.state IN ('matched','review') OR (q.state='pending' AND q.reason='provider_uncertain' AND q.due>now()+interval '10 minutes')) AND NOT q.blocked AND q.late_success IS NULL AND q.refund_value IS NULL AND q.checked<now()-interval '2 minutes'
 AND ((q.origin='api' AND q.provider='VTU 2' AND q.kind='data' AND NOT q.seen_success AND q.reason IN ('provider_uncertain','check_credentials','provider_failed_verify_refund','provider_failed_server_error_verify_refund') AND EXISTS(SELECT FROM public.api_transactions a WHERE a.id::text=q.source_id AND a.uid=q.uid AND a.meta_data->>'provider_request_id'=q.ref AND ${isOpen('a.status')}))
 OR (q.origin IN ('web','api') AND q.kind='data' AND q.provider='VTU 3' AND q.state='matched' AND q.reason IN ('verify_delivery_details','verification_only','verified_receipt')))
 AND NOT EXISTS(SELECT FROM ${E} e WHERE e.check_id=q.id AND e.event IN ('archive_06','revisit_07','failure_observation','receipt_recheck_041'))
 ORDER BY q.id LIMIT 50 FOR UPDATE SKIP LOCKED), changed AS (UPDATE ${Q} q SET state='waiting',due=now() FROM picked p WHERE q.id=p.id RETURNING q.id)
 INSERT INTO ${E}(check_id,event,reason,attempt) SELECT id,'revisit_07','fresh_history_requested',0 FROM changed`,
    [cfg.sources, cfg.gateways, cfg.engine_services],
  );
}
async function failed(cfg) {
  if (!cfg.sources.includes('web')) return;
  await pool.query(
    `WITH added AS (INSERT INTO ${Q}(origin,source_id,uid,ref,provider,kind,phone,network,amount,product,due)
 SELECT 'web',t.id::text,t.uid,t.request_id,t.provider,t.type,t.phone,CASE WHEN t.type='airtime' THEN lower(t.service_id) END,CASE WHEN t.type='airtime' THEN t.amount END,t.product,now()
 FROM public.transactions t WHERE t.type IN ('airtime','data') AND t.type=ANY($1::text[]) AND t.provider IN ('VTU 2','VTU 3') AND t.provider=ANY($2::text[]) AND t.created_at<now()-interval '24 hours' AND lower(t.status)='failed' AND t.balance_before::numeric>t.balance_after::numeric AND t.uid IS NOT NULL AND nullif(trim(t.phone),'') IS NOT NULL AND length(trim(t.request_id)) BETWEEN 1 AND 100
 AND NOT EXISTS(SELECT FROM ${Q} q WHERE q.origin='web' AND q.source_id=t.id::text)
 AND NOT EXISTS(SELECT FROM public.transactions z WHERE z.uid=t.uid AND z.id<>t.id AND (z.request_id=t.request_id OR z.transaction_ref=t.request_id) AND (z.type ~* '(credit|refund|return)' OR z.balance_after::numeric>z.balance_before::numeric))
 ORDER BY t.id DESC LIMIT 50 ON CONFLICT DO NOTHING RETURNING id)
 INSERT INTO ${E}(check_id,event,reason,attempt) SELECT id,'failed_audit_06','history_only',0 FROM added`,
    [cfg.engine_services, cfg.gateways],
  );
}
module.exports = { enrol, credit, revisit, failed };
