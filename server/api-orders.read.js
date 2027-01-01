'use strict';
// Owner-only transaction viewer. No provider requests, status mutations or wallet functions.
const base = `FROM public.api_transactions a LEFT JOIN public.users u ON u.uid=a.uid`;
const scalar = (k) =>
  `CASE WHEN jsonb_typeof(a.meta_data->'${k}') IN ('number','string') THEN left(a.meta_data->>'${k}',255) END`;
const provider = scalar('provider');
const providerRef = scalar('provider_request_id');
const partial = `case when jsonb_typeof(a.meta_data#>'{partial_refund,amount}') in ('number','string') and (a.meta_data#>>'{partial_refund,amount}') ~ '^[0-9]{1,16}([.][0-9]{1,8})?$' then a.meta_data#>>'{partial_refund,amount}' end`;
const fields = `a.id,a.uid,a.request_id,a.category,a.status,a.amount,a.amount_charged,a.discount,
 a.service_id,a.product_name,a.customer_id,a.created_at,u.email,u.full_name,
 ${provider} AS provider,${providerRef} AS provider_request_id,
 ${scalar('provider_reference')} AS provider_reference,${scalar('provider_order_id')} AS provider_order_id,
 coalesce(${scalar('phone')},${scalar('phone_number')}) AS phone, ${partial} AS partial_amount`;
const detail = `a.variation_id,coalesce(a.initial_balance,a.balance_before) AS initial_balance,
 coalesce(a.final_balance,a.balance_after) AS final_balance,
 ${scalar('network')} AS network,${scalar('plan_name')} AS plan_name,${scalar('data_plan')} AS data_plan,
 ${scalar('provider_status')} AS provider_status,${scalar('smm_order_id')} AS smm_order_id,
 ${scalar('refund_reason')} AS refund_reason, ${scalar('settlement')} AS settlement,
 a.meta_data AS private_metadata`;
const groups = {
  pending: `lower(a.status) ~ '^(pending|processing|in_progress|queued|initiated|on[-_ ]?hold|awaiting|unsettled|unconfirmed)(-api)?$'`,
  completed: `lower(a.status) ~ '^(completed|success|successful|delivered)(-api)?$'`,
  failed: `lower(a.status) ~ '^(failed|rejected|cancelled|canceled|declined)(-api)?$'`,
  refunded: `lower(a.status) ~ '^(refunded|reversed|partially_refunded)(-api)?$' OR (${partial}) IS NOT NULL`,
};
function check(ok) {
  if (!ok) throw Object.assign(new Error('Invalid search or filter'), { input: true });
}
function action(fn) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.session?.admin?.role !== 'admin')
      return res.status(403).json({ success: false, msg: 'Owner access required' });
    try {
      for (const v of Object.values(req.query))
        check(typeof v === 'string' && v.length <= 512 && !v.includes('\0'));
      await fn(req.query, res);
    } catch (err) {
      const bad = err.input || ['22007', '22008'].includes(err.code);
      if (!bad) console.error('[Admin API orders]', err.code || 'query failed');
      res.status(bad ? 400 : 500).json({
        success: false,
        msg: bad
          ? 'Check your search and filter values.'
          : 'Could not read API orders. Check database access.',
      });
    }
  };
}
function amount(field) {
  return `CASE WHEN btrim(${field}::text) ~ '^[0-9]{1,20}([.][0-9]{1,8})?$' THEN btrim(${field}::text)::numeric END`;
}
module.exports = function mount(router, pool, auth) {
  router.get(
    '/developer',
    auth,
    action(async (q, res) => {
      const page = Number(q.page || 1),
        pageSize = Number(q.pageSize || 20);
      check(
        Number.isSafeInteger(page) &&
          page >= 1 &&
          page <= 1000000 &&
          Number.isInteger(pageSize) &&
          pageSize >= 1 &&
          pageSize <= 100,
      );
      const args = [],
        conds = [],
        push = (v) => `$${args.push(v)}`;
      if (q.q?.trim()) {
        const pattern = push('%' + q.q.trim().replace(/[!%_]/g, '!$&') + '%');
        const search = [
          'a.request_id',
          'a.uid',
          'a.id::text',
          'a.category',
          'a.service_id',
          'a.product_name',
          'a.customer_id',
          'u.email',
          'u.full_name',
          provider,
          providerRef,
          scalar('provider_reference'),
          scalar('provider_order_id'),
          scalar('smm_order_id'),
          scalar('phone'),
          scalar('plan_name'),
        ];
        conds.push('(' + search.map((k) => `(${k}) ILIKE ${pattern} ESCAPE '!'`).join(' OR ') + ')');
      }
      if (q.group) {
        check(Object.hasOwn(groups, q.group));
        conds.push(`(${groups[q.group]})`);
      }
      for (const [k, col] of Object.entries({
        uid: 'a.uid',
        request_id: 'a.request_id',
        service_id: 'a.service_id',
        provider_request_id: providerRef,
      }))
        if (q[k]) conds.push(`(${col})=${push(q[k])}`);
      for (const [k, col] of Object.entries({ category: 'a.category', provider, email: 'u.email' }))
        if (q[k]) conds.push(`lower(${col})=lower(${push(q[k])})`);
      if (q.status)
        conds.push(
          `regexp_replace(lower(a.status),'-api$','')=regexp_replace(lower(${push(q.status)}::text),'-api$','')`,
        );
      for (const k of ['date_from', 'date_to'])
        if (q[k]) {
          check(/^\d{4}-\d\d-\d\d$/.test(q[k]));
          const end = k === 'date_to';
          conds.push(
            `a.created_at ${end ? '<' : '>='} ((${push(q[k])}::date + ${end ? 1 : 0})::timestamp AT TIME ZONE 'Africa/Lagos')`,
          );
        }
      const sort = {
        created_at: 'a.created_at',
        amount: amount('a.amount'),
        amount_charged: 'a.amount_charged',
        uid: 'a.uid',
        provider,
        status: 'a.status',
        category: 'a.category',
        request_id: 'a.request_id',
      };
      const [column, dir] = String(q.sort || 'created_at:desc').split(':');
      check(Object.hasOwn(sort, column) && ['asc', 'desc'].includes(dir));
      const from = base + (conds.length ? ' WHERE ' + conds.join(' AND ') : '');
      const [count, list] = await Promise.all([
        pool.query(`SELECT count(*) AS n ${from}`, args),
        pool.query(
          `SELECT ${fields} ${from} ORDER BY ${sort[column]} ${dir} NULLS LAST,a.uid,a.request_id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
          [...args, pageSize, (page - 1) * pageSize],
        ),
      ]);
      res.json({ success: true, page, pageSize, total: Number(count.rows[0].n), data: list.rows });
    }),
  );
  router.get(
    '/developer/detail',
    auth,
    action(async (q, res) => {
      check(q.uid && q.request_id && q.request_id.length <= 50);
      const order = await loadOrder(pool, q.uid, q.request_id);
      if (!order)
        return res
          .status(404)
          .json({ success: false, msg: 'No unique API order for this account and request.' });
      res.json({ success: true, order });
    }),
  );
};

// Project individual known fields only. No raw metadata, credentials, voucher PINs or power tokens.
function value(...options) {
  for (const x of options)
    if ((typeof x === 'string' || typeof x === 'number') && String(x).trim())
      return String(x).slice(0, 255);
  return null;
}
async function loadOrder(pool, uid, requestId) {
  const result = await pool.query(
    `SELECT ${fields},${detail},
 coalesce((SELECT json_agg(m ORDER BY m.created_at,m.type) FROM (
 SELECT t.type,t.request_id,t.status,t.amount,t.balance_before,t.balance_after,t.created_at
 FROM public.transactions t WHERE t.uid=a.uid AND t.request_id=a.request_id AND t.type IN (a.category||'_api_debit',a.category||'_api_credit')
 ) m),'[]'::json) AS wallet_entries
 ${base} WHERE a.uid=$1 AND a.request_id=$2 LIMIT 2`,
    [uid, requestId],
  );
  if (result.rowCount !== 1) return null;
  const { private_metadata: raw, ...order } = result.rows[0];
  const m = raw || {},
    partial = m.partial_refund || {},
    response = m.provider_response || {},
    data = response.data || {};
  const scalarStatus = (...args) => {
    const v = value(...args);
    return v && /^[a-z][a-z0-9 _-]{0,44}$/i.test(v) ? v : null;
  };
  const echoed = value(response['request-id'], data.request_id, response.request_id);
  if (echoed && echoed !== order.provider_request_id) order.receipt_request_id = echoed;
  order.provider_reference = value(
    order.provider_reference,
    m.reference,
    data.reference,
    response.reference,
  );
  order.provider_order_id = value(order.provider_order_id, data.order_id, response.order_id);
  order.provider_status = scalarStatus(
    partial.provider_status,
    order.provider_status,
    data.status,
    response.Status,
    response.status,
  );
  order.plan_name = value(order.plan_name, m['data-plan'], m.plan);
  order.partial_at = value(partial.at);
  order.refund_reason = scalarStatus(partial.reason, order.refund_reason, m.failure_reason);
  const info = {};
  for (const k of [
    'network_id',
    'provider_network_id',
    'plan_id',
    'discount_percent',
    'airtime_type',
    'meter_number',
    'meter_type',
    'disco',
    'customer_name',
    'band',
    'units',
    'smartcard_number',
    'bouquet',
    'subscription_type',
    'betting_platform',
    'quantity',
    'denomination',
    'plan_type',
    'smm_service_id',
    'provider_service_id',
    'service_name',
    'qty_for_charge',
    'price_ngn_per_1k',
    'username',
    'start_count',
    'remains',
    'delivered',
    'payout',
    'total_charge',
    'airtime_amount',
    'charge_percent',
    'flat_fee',
    'resolved_at',
    'provider_http_status',
    'provider_error_code',
  ]) {
    const v = value(m[k], partial[k], m.extra?.[k]);
    if (v !== null) info[k] = v;
  }
  if (order.category === 'electricity')
    info.token_recorded = value(m.token, m.extra?.token) ? 'Yes' : 'No';
  if (Array.isArray(m.fallback_chain_tried))
    info.attempted_providers = m.fallback_chain_tried
      .filter((k) => typeof k === 'string')
      .slice(0, 6)
      .join(' → ')
      .slice(0, 255);
  order.service_details = info;
  return order;
}
module.exports.linked = async (pool, tx) => {
  if (!/_api_(debit|credit)$/i.test(tx.type || '')) return null;
  const order = await loadOrder(pool, tx.uid, tx.request_id);
  if (!order || ![order.category + '_api_debit', order.category + '_api_credit'].includes(tx.type))
    return null;
  return order;
};
