'use strict';
const { randomUUID } = require('node:crypto');
const p = require('./providers'),
  s = require('./store');
function agrees(j, x) {
  const key = s.identity(x);
  return (
    !x.held &&
    x.uid === j.uid &&
    x.client_ref === j.client_ref &&
    key.provider === j.provider &&
    key.ref === j.ref &&
    j.service === x.service
  );
}
function receipt(j, b) {
  const z = j.bound;
  if (!z || !b || !j.ref || z.account !== p.account(j.provider)) return false;
  if (j.provider === '247') {
    if (
      /\b(?:token|electricity|meter|prepaid|postpaid|epin)\b/i.test(
        [b.response, b.api_response, b.message].join(' '),
      ) ||
      b['request-id'] !== j.ref ||
      b.token ||
      b.data?.token ||
      !['airtime', 'data'].includes(j.service)
    )
      return false;
    if (
      (b.phone != null &&
        (!p.phone(b.phone) || p.phone(b.phone) !== p.phone(z.recipient || z.customer))) ||
      (b.data_plan != null && String(b.data_plan) !== z.code)
    )
      return false;
    if (b.amount != null && p.cents(b.amount) !== (z.profile === 'budget' ? z.cost : z.gross))
      return false;
    return true;
  }
  if (j.provider === 'vtu')
    return (
      b.data?.request_id === j.ref &&
      (b.data?.amount == null || p.cents(b.data.amount) === z.gross) &&
      (!b.data?.service_id || b.data.service_id === z.serviceId) &&
      (!b.data?.customer_id || String(b.data.customer_id) === z.customer)
    );
  if (j.service !== 'data') return false;
  if (j.provider === 'fast') {
    const d = b.data;
    return (
      d.type === 'GIFTING' &&
      p.phone(d.beneficiary) === z.recipient &&
      p.clean(d.network) === z.network &&
      p.clean(d.volume) === z.volume &&
      p.cents(d.amount) === z.cost &&
      p.cents(d.fee) === 0
    );
  }

  return false;
}
async function apply(c, j, x, out) {
  const api = j.source === 'api',
    airWeb = !api && ['airtime', 'tv'].includes(j.service),
    debitKind = api ? j.service + '_api_debit' : j.service,
    creditKind = api ? j.service + '_api_credit' : j.service + '_refund',
    z = j.bound,
    credit = out.state === 'failed';
  if (
    !agrees(j, x) ||
    z.account !== p.account(j.provider) ||
    x.status !==
      (api
        ? 'processing-api'
        : airWeb
          ? j.service === 'tv'
            ? 'processing'
            : 'pending'
          : 'PROCESSING') ||
    p.cents(x.b0) !== z.before ||
    p.cents(x.b1) !== z.after ||
    z.before - z.after !== z.debit ||
    !z.debit ||
    p.cents(x.amount) !== z.debit ||
    (z.profile === 'budget'
      ? p.phone(x.recipient) !== z.recipient || x.plan_code !== z.code
      : String(x.recipient) !== z.customer || p.cents(x.gross) !== z.gross)
  )
    return 'changed_debit';
  if (!(await require('./ownership').verify(c))) return 'trigger_review_required';
  const conflict = await require('./ownership').legacy(c, j);
  if (conflict) return conflict;
  const ledger = await c.query(
    `select *,${s.heldSQL} held,amount::text raw_amount,balance_before::text raw_before,balance_after::text raw_after from public.transactions where uid=$2 and (request_id=$1 or transaction_ref=$1) for update`,
    [j.client_ref, j.uid],
  );
  const t = ledger.rows[0];
  if (
    ledger.rowCount !== 1 ||
    String(t.uid) !== j.uid ||
    t.request_id !== j.client_ref ||
    (airWeb
      ? t.transaction_ref != null && t.transaction_ref !== j.client_ref
      : t.transaction_ref !== j.client_ref) ||
    t.type !== debitKind ||
    t.status !== x.status ||
    t.held ||
    String(t.ia_settle_id) !== z.ledgerKey ||
    (!api && String(t.ia_settle_id) !== String(j.origin_id)) ||
    p.cents(t.raw_amount) !== (airWeb ? z.gross : z.debit) ||
    (airWeb &&
      (t.service_id !== z.serviceId ||
        String(t.variation_id || '') !== z.variation ||
        p.cents(t.amount_charged) !== z.debit)) ||
    p.cents(airWeb ? (t.fee ?? 0) : t.fee) !== 0 ||
    p.cents(t.raw_before) !== z.before ||
    p.cents(t.raw_after) !== z.after ||
    /refund|revers|credit|success|delivered/i.test(t.message || '')
  )
    return 'ledger_conflict';
  const mirror = await c.query(
    `select *,amount_charged::text raw_charged,initial_balance::text raw_before,final_balance::text raw_after from public.api_transactions where (uid=$3 and request_id=$1) or meta_data->>'provider_request_id'=$2 for update`,
    [j.client_ref, j.ref, j.uid],
  );
  const a = mirror.rows[0];
  if (
    mirror.rowCount !== (api ? 1 : 0) ||
    (api &&
      (a.uid !== j.uid ||
        a.request_id !== j.client_ref ||
        p.cents(a.raw_charged) !== z.debit ||
        p.cents(a.raw_before) !== z.before ||
        p.cents(a.raw_after) !== z.after ||
        p.cents(a.amount) == null ||
        (z.profile !== 'budget' &&
          (a.service_id !== z.serviceId || String(a.variation_id || '') !== z.variation)) ||
        String(a.id) !== String(j.origin_id) ||
        Object.keys(a.meta_data).some((k) =>
          /refund|revers|credit|partial|provider_response|resolved|token/.test(k),
        )))
  )
    return 'api_conflict';
  const u = await s.one(
    c,
    'select balance::text balance,webhook_events from public.users where uid=$1 for update',
    [j.uid],
  );
  if (!u || p.cents(u.balance) == null) return 'wallet_unavailable';
  const amount = (z.debit / 100).toFixed(2),
    ref = credit ? 'IA-R-' + randomUUID() : null,
    status = api
      ? credit
        ? 'refunded-api'
        : 'completed-api'
      : airWeb
        ? credit
          ? 'refunded'
          : 'success'
        : credit
          ? 'REFUNDED'
          : 'SUCCESS';
  if (credit) {
    await c.query(
      `insert into ia_settle.returns(source,origin_id,ledger_id,provider,ref,refund_ref,amount) values($1,$2,$3,$4,$5,$6,$7)`,
      [j.source, j.origin_id, t.ia_settle_id, j.provider, j.ref, ref, amount],
    );
    const wallet = await c.query(
      'update public.users set balance=balance+$1::numeric where uid=$2 returning balance',
      [amount, j.uid],
    );
    if (wallet.rowCount !== 1 || p.cents(wallet.rows[0].balance) !== p.cents(u.balance) + z.debit)
      throw Error('Wallet mismatch');
    const entry = await c.query(
      `insert into public.transactions(uid,request_id,transaction_ref,type,status,amount,fee,balance_before,balance_after,created_at,message) values($1,$2,$3,$4,$5,$6,0,$7,$8,now(),$9)`,
      [
        j.uid,
        ref,
        j.client_ref,
        creditKind,
        status,
        amount,
        u.balance,
        wallet.rows[0].balance,
        'Refund for ' + j.client_ref,
      ],
    );
    if (entry.rowCount !== 1) throw Error('Missing credit');
  }
  const msg = credit ? 'Failed • refunded ' + ref : 'Delivery verified';
  const saved = await c.query(
    'update public.transactions set status=$1,message=$2 where ia_settle_id=$3 and status=$4 and uid=$5 and request_id=$6 and type=$7 returning status',
    [status, msg, t.ia_settle_id, t.status, j.uid, j.client_ref, t.type],
  );
  if (saved.rowCount !== 1 || saved.rows[0]?.status !== status) throw Error('Stale ledger');
  if (!api && !credit && j.service !== 'tv') {
    const refs = await c.query(
      "select id from public.referrals where referred_uid=$1 and status='pending' and expires_at>now() for update",
      [j.uid],
    );
    if (refs.rowCount > 1) throw Error('Referral conflict');
    if (refs.rowCount)
      await c.query(
        `update public.referrals set transaction_count=coalesce(transaction_count,0)+1,total_spent=coalesce(total_spent,0)+$1::numeric,status=case when coalesce(transaction_count,0)+1>=10 and coalesce(total_spent,0)+$1::numeric>=1000 then 'qualified' else status end,qualified_at=case when coalesce(transaction_count,0)+1>=10 and coalesce(total_spent,0)+$1::numeric>=1000 then now() else qualified_at end where id=$2`,
        [amount, refs.rows[0].id],
      );
  }
  if (api) {
    const done = await c.query(
      `update public.api_transactions set status=$1,meta_data=meta_data||$2::jsonb,updated_at=now() where id=$3 and status='processing-api' and uid=$4 and request_id=$5 and category=$6 returning status`,
      [
        status,
        {
          settlement: out,
          refund_ref: ref,
          ...(credit
            ? {
                refund_reason:
                  out.reason === 'confirmed_absence' ? 'provider_absence' : 'provider_failed',
              }
            : {}),
        },
        a.id,
        j.uid,
        j.client_ref,
        j.service,
      ],
    );
    if (done.rowCount !== 1 || done.rows[0]?.status !== status) throw Error('Stale API');
    const event = 'transaction.status_changed';
    if (u.webhook_events != null && !Array.isArray(u.webhook_events))
      throw Error('Unknown webhook settings');
    if (
      !Array.isArray(u.webhook_events) ||
      !u.webhook_events.length ||
      u.webhook_events.includes(event)
    ) {
      const stamp = new Date().toISOString();
      const data = {
        order_id: a.id,
        request_id: j.client_ref,
        status,
        message: msg,
        category: a.category,
        service_id: a.service_id,
        product_name: a.product_name,
        amount: Number(a.amount),
        amount_charged: Number(amount),
        refund_ref: ref,
        timestamp: stamp,
      };
      const queued = await c.query(
        `insert into public.webhook_outbox(uid,event,payload,attempts,status,next_attempt_at,created_at,updated_at) values($1,$2,$3,0,'queued',now(),now(),now())`,
        [j.uid, event, { id: 'evt_' + randomUUID(), type: event, created_at: stamp, data }],
      );
      if (queued.rowCount !== 1) throw Error('Missing event');
    }
  }
  // RETURNING cannot observe changes issued by an AFTER trigger. Re-read before leaving the savepoint.
  const post = await s.one(
    c,
    `select (select balance::text from public.users where uid=$1) wallet,
    exists(select from public.transactions where ia_settle_id=$2 and uid=$1 and request_id=$3 and type=$4 and status=$5 and amount=$10::numeric) debit,
    exists(select from public.api_transactions where uid=$1 and request_id=$3 and status=$5 and category=$11) api,
    exists(select from public.transactions where uid=$1 and request_id=$7 and transaction_ref=$3 and status=$5 and type=$8 and amount=$6::numeric and balance_before=$9::numeric and balance_after=$9::numeric+$6::numeric) returned`,
    [
      j.uid,
      t.ia_settle_id,
      j.client_ref,
      t.type,
      status,
      amount,
      ref,
      creditKind,
      u.balance,
      t.raw_amount,
      j.service,
    ],
  );
  if (
    !post.debit ||
    (api && !post.api) ||
    (credit && !post.returned) ||
    p.cents(post.wallet) !== p.cents(u.balance) + (credit ? z.debit : 0)
  )
    throw Error('Unexpected settlement side effect');
  await s.audit(c, j, credit ? 'refund_committed' : 'delivery_committed', { status, amount, ref });
  return credit ? 'refunded' : 'complete';
}
module.exports = { agrees, receipt, apply };
