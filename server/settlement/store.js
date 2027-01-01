'use strict';
const p = require('./providers');
const active = () =>
  require('./settings').enabled() || ['observe', 'pilot'].includes(process.env.IA_SETTLEMENT);
const pilot = () =>
  require('./finance').pinned() ||
  (process.env.IA_SETTLEMENT === 'pilot' && process.env.IA_SINGLE_WRITER === 'verified');
const owns = (name) => require('./policy').enabled({ 'VTU 2': '247', 'VTU 3': 'fast' }[name], 'budget');
const open = (s) =>
  /^(processing|pending|queued|unsettled|initiated|on-hold|unconfirmed|awaiting|in_progress)(-api)?$/i.test(
    s || '',
  );
const key = (source) => (source === 'web' ? 'ia_settle_id' : 'id');
// Correlated by the new identity, never by the ambiguous old ID alone.
const heldSQL = `(exists(select from ia_settle.r03_hold h where h.origin_id=transactions.ia_settle_id) or exists(select from public.transactions twin where twin.id=transactions.id and twin.ia_settle_id<>transactions.ia_settle_id))`;
function eligiblePlan(plan) {
  if (
    !plan ||
    String(plan.id) === '38' ||
    (Number(plan.network_id) === 1 && String(plan.data_plan).trim() === '012931')
  )
    return false;
  return (
    !!p.cents(plan.provider_price) &&
    /^[0-9]{1,6}(?:[.][0-9]{1,3})? *(?:mb|gb|tb)$/i.test(String(plan.volume || '').trim()) &&
    parseFloat(plan.volume) > 0
  );
}
const src = {
  web: `select 'web' as source,ia_settle_id as origin_id,${heldSQL} as held,uid::text,request_id::text client_ref,provider::text vendor,lower(type::text) service,status::text,created_at,case when amount_charged is null then amount when trim(amount_charged::text) ~ '^[0-9]{1,12}([.][0-9]{1,2}0*)?$' then trim(amount_charged::text)::numeric else null end amount,transaction_ref::text alt,case when lower(type)='electricity' then coalesce(to_jsonb(transactions)->>'token','')='' and lower(coalesce(to_jsonb(transactions)->>'variation_id',''))<>'postpaid' else false end missing_token,null::text settlement,case when lower(type)='airtime' then to_jsonb(transactions)->>'extra' end chain,case when type='tv' then customer_id::text else phone::text end recipient,service_id::text plan_code,balance_before b0,balance_after b1,amount::text as gross from public.transactions`,
  api: `select 'api' as source,id as origin_id,false as held,uid::text,request_id::text client_ref,meta_data->>'provider' vendor,lower(category::text) service,status::text,created_at,amount_charged amount,meta_data->>'provider_request_id' alt,(category='electricity' and coalesce(meta_data->>'token','')='' and lower(coalesce(meta_data->>'meter_type',''))<>'postpaid') missing_token,case when lower(coalesce(meta_data->>'note','')) like 'upstream disabled%' then 'not_dispatched' else meta_data->>'settlement' end settlement, (meta_data->'fallback_chain_tried')::text chain,customer_id::text recipient,meta_data->>'data_plan' plan_code,initial_balance b0,final_balance b1,amount::text gross from public.api_transactions`,
};
async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("set local lock_timeout='3s'; set local statement_timeout='12s'");
    const v = await fn(c);
    await c.query('COMMIT');
    return v;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
const one = async (c, q, v) => (await c.query(q, v)).rows[0];
const audit = (c, j, action, details = {}, actor = 'worker') =>
  c.query('insert into ia_settle.events(source,origin_id,actor,action,details) values($1,$2,$3,$4,$5)', [
    j?.source,
    j?.origin_id,
    actor,
    action,
    details,
  ]);
const get = (c, j, lock = false) =>
  one(c, src[j.source] + ` where ${key(j.source)}=$1` + (lock ? ' FOR UPDATE' : ''), [j.origin_id]);
function identity(x) {
  const provider = p.route(x);
  let ref = x.source === 'api' ? x.alt : x.client_ref;
  if (x.service === 'airtime') {
    let trail;
    try {
      const d = JSON.parse(x.chain);
      trail = Array.isArray(d) ? d : d?.tried_providers;
    } catch {}
    if (
      !Array.isArray(trail) ||
      !trail.length ||
      trail.at(-1) !== x.vendor ||
      new Set(trail).size !== trail.length ||
      provider === 'contract'
    )
      ref = null;
  }
  if (x.source === 'web' && x.service === 'data' && ['fast', '247'].includes(provider) && x.alt !== ref)
    ref = null;

  if (x.source === 'api' && x.settlement === 'not_dispatched') ref = null;
  if (!x.vendor && provider === 'ck') ref = null;
  return { provider, ref: ref || null };
}
function possible(x) {
  const { provider, ref } = identity(x);
  return (
    !x.held &&
    open(x.status) &&
    p.validRef(ref) &&
    p.registry[provider]?.services.includes(x.service) &&
    !!p.registry[provider]?.parse
  );
}
async function discover(c, x, manual = false) {
  const { provider, ref } = identity(x);
  const ok = possible(x) && !manual;
  const j = await one(
    c,
    `insert into ia_settle.jobs(source,origin_id,uid,client_ref,ref,provider,service,state,reason,due) values($1,$2,$3,$4,$5,$6,$7,$8,$9,case when $8='queued' then greatest(now(),$10::timestamptz+interval '3 minutes') end) on conflict do nothing returning *`,
    [
      x.source,
      x.origin_id,
      x.uid ?? '',
      x.client_ref ?? '',
      ref,
      provider,
      x.service || 'unknown',
      ok ? 'queued' : 'review',
      x.held
        ? 'shared_legacy_id'
        : ok
          ? 'historical_observation'
          : x.missing_token
            ? 'check_power_token'
            : !open(x.status)
              ? 'inspect_ledger'
              : 'manual_or_missing_route',
      x.created_at,
    ],
  );
  if (j) await audit(c, j, 'indexed', { provider, reason: j.reason });
  return j;
}
async function scan(pool, source) {
  return tx(pool, async (c) => {
    const name = 'scan:' + source;
    await c.query('insert into ia_settle.controls(name) values($1) on conflict do nothing', [name]);
    const cur = await one(
      c,
      'select * from ia_settle.controls where name=$1 and due<=now() for update skip locked',
      [name],
    );
    if (!cur) return;
    const { rows } = await c.query(
      `select * from (${src[source]} where ${key(source)}>$1 order by ${key(source)} limit 500) x order by origin_id`,
      [cur.cursor_id],
    );
    const jobs = await c.query(
      `select origin_id::text id,state,bound is not null owned from ia_settle.jobs where source=$1 and origin_id=any($2::bigint[])`,
      [source, rows.map((x) => x.origin_id)],
    );
    const byId = new Map(jobs.rows.map((j) => [j.id, j]));
    for (const x of rows) {
      const j = byId.get(String(x.origin_id));
      if (x.held) {
        await c.query(
          `insert into ia_settle.r03_hold(origin_id,legacy_id) select ia_settle_id,id from public.transactions where ia_settle_id=$1 on conflict do nothing`,
          [x.origin_id],
        );
        if (!j) await discover(c, x, true);
        else if (!['complete', 'refunded', 'review'].includes(j.state)) {
          const moved = await c.query(
            `update ia_settle.jobs set state='review',reason='shared_legacy_id',due=null,lease=null,expires=null where source='web' and origin_id=$1 and state=$2`,
            [x.origin_id, j.state],
          );
          if (moved.rowCount) await audit(c, x, 'shared_legacy_id');
        }
        continue;
      }
      if (j) {
        if (
          !j.owned &&
          !x.missing_token &&
          /^(success|completed|successful|refunded|paid)(-api)?$/i.test(x.status) &&
          !open(x.status) &&
          !['closed', 'checking'].includes(j.state)
        ) {
          const done = await one(
            c,
            `update ia_settle.jobs set state='closed',reason='source_changed',due=null where source=$1 and origin_id=$2 and state=$3 returning *`,
            [source, x.origin_id, j.state],
          );
          if (done) await audit(c, x, 'external_status', { status: x.status });
        }
        continue;
      }
      if (/_api_(credit|debit)$/.test(x.service)) continue;
      if (
        (x.missing_token && /^(success|completed|successful)(-api)?$/i.test(x.status)) ||
        !/^(success|successful|completed|paid|refunded|reversed)(-api)?$/i.test(x.status || '')
      )
        await discover(c, x);
    }
    await c.query(
      `update ia_settle.controls set cursor_id=$2,heartbeat=now(),last_result=$3,due=now()+interval '5 seconds' where name=$1`,
      [name, rows.length === 500 ? rows.at(-1).origin_id : 0, `${rows.length} inspected`],
    );
    return rows.length;
  });
}
// Only called after the actual debit and mirror insert, using the SAME client before COMMIT.
async function bind(c, x) {
  if (!owns(x.plan.provider)) return;
  if (
    x.plan.provider === 'VTU 2' &&
    (!/^[1-9][0-9]*$/.test(x.plan.data_plan) || !Number.isSafeInteger(Number(x.plan.data_plan)))
  )
    throw Error('Unsafe 247 plan mapping');
  if (!eligiblePlan(x.plan)) throw Error('Plan verification unavailable');
  const locked = await one(
    c,
    `select id,provider,network_id,data_plan,volume,provider_price::text provider_price from public.api247_data_plans where id=$1 and active for share`,
    [x.plan.id],
  );
  if (
    !eligiblePlan(locked) ||
    locked.provider !== x.plan.provider ||
    locked.data_plan !== x.plan.data_plan ||
    locked.network_id !== x.plan.network_id ||
    locked.volume !== x.plan.volume ||
    p.cents(locked.provider_price) !== p.cents(x.plan.provider_price)
  )
    throw Error('Changed plan');
  const debit = await c.query(
    `select ia_settle_id,${heldSQL} held from public.transactions where uid=$1 and request_id=$2 and type=$3 for update`,
    [x.uid, x.client, x.source === 'web' ? 'data' : 'data_api_debit'],
  );
  if (debit.rowCount !== 1 || debit.rows[0].held) throw Error('No unique eligible debit');
  const ledgerKey = String(debit.rows[0].ia_settle_id);
  if (x.source === 'web') x.id = ledgerKey;
  const provider = x.plan.provider === 'VTU 2' ? '247' : 'fast',
    account = p.account(provider);
  const settings = await one(
    c,
    `select * from ia_settle.controls where name=$1 and enabled and heartbeat>now()-interval '2 minutes' for share`,
    [provider],
  );
  if (
    !settings ||
    !account ||
    !p.validRef(x.ref) ||
    !p.phone(x.phone) ||
    !x.amount ||
    p.cents(x.before) - p.cents(x.after) !== p.cents(x.amount)
  )
    throw Error('Settlement preflight unavailable');
  if (!(await require('./ownership').verify(c))) throw Error('Transaction trigger review required');
  if (
    await require('./ownership').legacy(c, {
      source: x.source,
      uid: x.uid,
      client_ref: x.client,
      ref: x.ref,
    })
  )
    throw Error('Existing journal requires reconciliation');
  const duplicate = await one(
    c,
    `select exists(select 1 from public.transactions where (request_id=$1 or transaction_ref=$1) and not (uid=$2 and request_id=$3)) or exists(select 1 from public.api_transactions where meta_data->>'provider_request_id'=$1 and not(uid=$2 and request_id=$3)) conflict`,
    [x.ref, x.uid, x.client],
  );
  if (duplicate.conflict) throw Error('Conflicting receipt');
  const a = await one(c, 'select balance::text balance from public.users where uid=$1 for update', [
    x.uid,
  ]);
  if (p.cents(a?.balance) !== p.cents(x.after) || p.cents(x.after) == null)
    throw Error('Invalid debit snapshot');
  const plan = x.plan;
  const bound = {
    profile: 'budget',
    ledgerKey,
    planId: String(locked.id),
    account,
    before: p.cents(x.before),
    after: p.cents(x.after),
    debit: p.cents(x.amount),
    recipient: p.phone(x.phone),
    code: String(plan.data_plan),
    network: ['', 'mtn', 'glo', '9mobile', 'airtel'][plan.network_id],
    volume: p.clean(plan.volume),
    cost: p.cents(plan.provider_price),
  };
  if (!bound.debit || !bound.cost || !bound.network || !bound.volume)
    throw Error('Plan verification unavailable');
  await require('./finance').authorize(c, provider, bound);
  const j = await one(
    c,
    `insert into ia_settle.jobs(source,origin_id,uid,client_ref,ref,provider,service,bound,reason,due) values($1,$2,$3,$4,$5,$6,'data',$7,'dispatching',now()+interval '4 minutes') returning *`,
    [x.source, x.id, x.uid, x.client, x.ref, provider, bound],
  );
  await audit(c, j, 'debit_bound', { provider, debit: bound.debit });
  return j;
}
async function sent(pool, source, id, hint) {
  await tx(pool, async (c) => {
    const j = await one(
      c,
      `update ia_settle.jobs set due=now()+interval '45 seconds',reason='query_required',bound=bound||'{"dispatch_returned":true}'::jsonb,positive=positive or $3 where source=$1 and origin_id=$2 and state='queued' and bound is not null returning *`,
      [source, id, hint],
    );
    if (j) await audit(c, j, 'dispatch_returned', { positiveHint: hint });
  });
}
async function nudge(pool, source, id) {
  if (!active()) return 'manual_review';
  return tx(pool, async (c) => {
    const x = await get(c, { source, origin_id: id });
    if (x?.held) return 'manual_review';
    if (!x || !open(x.status)) return 'no_change';
    await discover(c, x);
    const j = await one(c, `select state from ia_settle.jobs where source=$1 and origin_id=$2`, [
      source,
      id,
    ]);
    return ['queued', 'waiting', 'checking'].includes(j?.state)
      ? 'verification_scheduled'
      : 'manual_review';
  });
}
module.exports = {
  active,
  heldSQL,
  eligiblePlan,
  pilot,
  owns,
  open,
  src,
  tx,
  one,
  audit,
  get,
  identity,
  possible,
  discover,
  scan,
  bind,
  sent,
  nudge,
};
module.exports.hint = (b) =>
  !!(
    b?.token ||
    b?.data?.token ||
    b?.success === true ||
    b?.data?.success === true ||
    b?.delivered === true
  ) ||
  [
    b?.status,
    b?.Status,
    b?.data?.status,
    b?.data?.Status,
    b?.response,
    b?.api_response,
    b?.message,
    b?.data?.message,
    b?.data?.response,
  ].some((v) => /success|deliver|gifted|completed|credited|approved/i.test(v || ''));
// Precondition for legacy developer refunds; a credit is never a debit.
module.exports.checkDebit = async (c, uid, ref, a) => {
  const amount = p.cents(a.amount_charged);
  if (
    !open(a.status) ||
    !amount ||
    a.meta_data?.partial_refund ||
    a.meta_data?.refund_ref ||
    a.meta_data?.refund_reason ||
    p.cents(a.initial_balance) == null ||
    p.cents(a.final_balance) == null ||
    p.cents(a.initial_balance) - p.cents(a.final_balance) !== amount
  )
    throw Error('Unverified API debit');
  const rows = await c.query(
    'select * from public.transactions where uid=$1 and (request_id=$2 or transaction_ref=$2) for update',
    [uid, ref],
  );
  const d = rows.rows[0];
  if (
    rows.rowCount !== 1 ||
    d.request_id !== ref ||
    d.type !== a.category + '_api_debit' ||
    !open(d.status) ||
    p.cents(d.amount) !== amount ||
    p.cents(d.balance_before) !== p.cents(a.initial_balance) ||
    p.cents(d.balance_after) !== p.cents(a.final_balance)
  )
    throw Error('Conflicting API ledger');
  if (
    active() &&
    (await one(
      c,
      `select 1 from ia_settle.jobs where source='api' and origin_id=$1 and bound is not null`,
      [a.id],
    ))
  )
    throw Error('Bound order requires engine settlement');
};
module.exports.withdrawal = (t) => {
  const a = p.cents(t?.amount),
    fee = p.cents(t?.fee),
    b = p.cents(t?.balance_before),
    after = p.cents(t?.balance_after);
  return (
    !!a &&
    fee !== null &&
    b !== null &&
    after !== null &&
    b - after === a + fee &&
    ['pending', 'processing'].includes(t?.status || t?.current_status)
  );
};
module.exports.pending = (res, request_id) =>
  res.status(202).json({
    success: true,
    status: 'processing',
    request_id,
    message: 'Awaiting verification. Check the existing order; do not repurchase.',
    next_action: 'check_status',
  });
