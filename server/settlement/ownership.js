'use strict';
// No automatic take-over of another journal. RLS that can hide a row is not proof of absence.
async function legacy(c, x) {
  const {
    rows: [r],
  } = await c.query(
    `select row_security_active('cafe_ops.dp_orders'::regclass) or row_security_active('cafe_ops.air_watch'::regclass) or row_security_active('cafe_ops.gift_claims_v4'::regclass) hidden,
 exists(select from cafe_ops.dp_orders where (channel=$1 and uid=$2 and request=$3) or reference=$4) dp,
 exists(select from cafe_ops.air_watch where (channel=$1 and uid=$2 and request=$3) or reference=$4) watched,
 exists(select from cafe_ops.gift_claims_v4 where request_id in ($3,$4) or return_ref in ($3,$4)) gift`,
    [x.source, x.uid, x.client_ref, x.ref],
  );
  if (r.hidden) return 'legacy_visibility_unknown';
  if (r.dp) return 'legacy_data_journal';
  if (r.watched) return 'legacy_air_journal';
  if (r.gift) return 'gift_journal';
  return null;
}
async function signature(c) {
  const {
    rows: [r],
  } = await c.query(
    `select coalesce(encode(sha256(convert_to(string_agg(pg_get_triggerdef(t.oid)||':'||t.tgenabled::text||':'||pg_get_functiondef(t.tgfoid),E'\\n' order by t.tgname),'UTF8')),'hex'),'none') signature from pg_trigger t where t.tgrelid='public.transactions'::regclass and not t.tgisinternal`,
  );
  return r.signature;
}
async function verify(c) {
  const current = await signature(c);
  // Only the exact previously reviewed transaction-trigger set may be used without an operator pin.
  const approved =
    process.env.IA_REVIEWED_TRIGGER_SET ||
    (require('./settings').enabled() && !['observe', 'pilot'].includes(process.env.IA_SETTLEMENT)
      ? 'e0069637f680895abe43604d1ff2fd762ffb4161ca7049092d2fd621fea94f62'
      : null);
  return current === approved;
}
module.exports = { legacy, signature, verify };
