'use strict';
// Source-specific ledgers. Never expose raw rows; no credentials, messages, recovery payloads, links or voucher material.
const tables = {
  legacyAir: ['cafe_ops.air_watch', 'request', 'state', null, 'provider', 'reference'],
  legacyData: ['cafe_ops.dp_orders', 'request', 'channel', null, null, 'reference'],
  legacyChecks: ['cafe_ops.dp_checks', 'reference', 'state'],
  airAttempts: ['public.airtime_provider_attempts', 'request_id', 'status', null, 'provider'],
  requeryHistory: ['public.requery_logs', 'transaction_id', 'status'],
  conversions: ['public.a2c_transactions', 'request_id', 'status', 'amount', 'provider'],
  legacySales: ['public.airtime_sales', 'request_id', 'status', 'payout_amount'],
  social: ['public.smm_orders', 'request_id', 'status', 'amount_ngn', null, 'provider_order_id'],
  tickets: ['public.ticket_orders', 'ref', 'status', 'total_amount'],
  exams: ['cafe_ops.exam_orders_v1', 'client_ref', 'state', null, null, 'provider_ref'],
  claims: ['cafe_ops.gift_claims_v4', 'request_id', 'stage', null, 'provider'],
  giftAir: ['cafe_ops.gift_air_queue_v5', 'entry_id', 'state', 'face_value', 'channel'],
};
module.exports = async (pool, key, page, q) => {
  if (!Object.hasOwn(tables, key)) return { sources: Object.keys(tables) };
  const [table, ref, status, amount, vendor, upstream] = tables[key];
  const pick = (k) => (k ? `j->>'${k}'` : 'null::text');
  const offset = Math.min(100000, Math.max(0, (Number.parseInt(page) || 1) - 1)) * 30;
  if (!(await pool.query('select to_regclass($1) found', [table])).rows[0].found)
    return { missing: true, rows: [] };
  const data = await pool.query(
    `select * from (select coalesce(${pick(ref)},j->>'id') client_ref,${pick(status)} status,${pick(amount)} amount,${pick(vendor)} vendor,${pick(upstream)} upstream,j->>'uid' uid,coalesce(j->>'created_at',j->>'changed',j->>'attempted_at',j->>'checked',j->>'at') created_at,coalesce(j->>'id',j->>'entry_id',j->>'ref',j->>'reference') record from (select to_jsonb(t) j from ${table} t) r) a where $1='' or $1 in (client_ref,uid,record,upstream) order by created_at desc nulls last,record desc limit 31 offset ${offset}`,
    [String(q || '').slice(0, 150)],
  );
  return { rows: data.rows.slice(0, 30), more: data.rowCount > 30 };
};
