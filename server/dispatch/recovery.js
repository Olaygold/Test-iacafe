'use strict';
const { pool, one, Q, N, log, P } = require('./core');
const { missing } = require('./attempt');
const A = 'cafe_ops.engine_attempts_v3',
  E = 'cafe_ops.engine_events_v3';
function history(x, r) {
  const { http, b } = r,
    d = b?.data || {};
  if ([401, 403].includes(http)) return { state: 'review', reason: 'check_credentials' };
  if (['credentials_unavailable', 'unsupported_reference'].includes(r.transport))
    return { state: 'review', reason: r.transport };
  if (http === 404 || ([200, 400, 422].includes(http) && missing(b))) {
    const conflicting =
      [d.status, d.Status, b?.Status].some((v) =>
        /success|delivered|completed|approved|refunded|reversed/i.test(v),
      ) ||
      b?.token ||
      d.token ||
      [d.reference, d.request_id, b?.['request-id'], b?.reference, b?.request_id, d['request-id']].some(
        (v) => v != null && v !== x.ref,
      );
    return conflicting
      ? { state: 'review', reason: 'conflicting_history' }
      : { state: 'pending', reason: 'reference_not_found' };
  }
  if (!http) return { state: 'pending', reason: r.transport || 'no_response' };
  if ([502, 503, 504].includes(http)) return { state: 'pending', reason: 'http_' + http };
  if (x.provider !== 'VTU 1') return P.classify(x, r, true);
  if (http === 401 || http === 403) return { state: 'review', reason: 'check_credentials' };
  const customer = ['cable', 'betting'].includes(x.kind);
  const valueMatch =
    http === 200 &&
    !!x.ref &&
    d.request_id === x.ref &&
    (!b.request_id || b.request_id === x.ref) &&
    Number(x.amount) > 0 &&
    Number(d.amount) === Number(x.amount);
  const recipient = customer
    ? !!x.phone && String(d.customer_id) === x.phone
    : !!P.phone(x.phone) && P.phone(d.phone || d.customer_id) === P.phone(x.phone);
  if (
    http === 200 &&
    d.request_id === x.ref &&
    ['pending', 'processing', 'processing-api', 'queued'].includes(String(d.status).toLowerCase())
  )
    return { state: 'pending', reason: 'provider_processing' };
  if (
    valueMatch &&
    recipient &&
    x.origin === 'api' &&
    (!b.request_id || b.request_id === x.ref) &&
    !(Number(b.code) >= 400) &&
    ![102, 202, 408, 409, 429].includes(+b.code) &&
    !d.meta_data?.token &&
    ['refunded', 'reversed'].includes(String(d.status).toLowerCase()) &&
    ['success', 'successful'].includes(String(b.status || b.code).toLowerCase()) &&
    !b.error &&
    !d.error &&
    ![b, d].some(
      (v) =>
        v.success === false ||
        v.token ||
        v.units ||
        v.pin ||
        v.partial ||
        v.delivered ||
        (v.Status && String(v.Status).toLowerCase() !== String(d.status).toLowerCase()),
    ) &&
    !/pending|partial|processing|deliver|completed|duplicate|timeout|not |error/i.test(
      [b.message, d.message, b.response, d.response].join(' '),
    ) &&
    x.network &&
    String(d.service_id || '').toLowerCase() === x.network &&
    (!['data', 'cable'].includes(x.kind) || (x.product && String(d.variation_id) === x.product))
  )
    return { state: 'reversed', reason: 'provider_reversal' };
  const match =
    require('./vtu-check')(b, x.ref) === 'success' &&
    http === 200 &&
    d.request_id === x.ref &&
    (!b.request_id || b.request_id === x.ref) &&
    ['success', 'successful', 'completed', 'completed-api', 'delivered'].includes(
      String(d.status).toLowerCase(),
    ) &&
    ['success', 'successful', 'completed', ''].includes(String(b.status || '').toLowerCase()) &&
    !b.error &&
    !d.error &&
    b.success !== false &&
    d.success !== false &&
    !(+b.code >= 400) &&
    !/fail|revers|pending|refund|unsuccess|not |processing|duplicate|timeout|error/i.test(
      [b.message, d.message, b.response, d.response].join(' '),
    ) &&
    Number(x.amount) > 0 &&
    Number(d.amount) === Number(x.amount);
  const target = customer
    ? !!x.phone && String(d.customer_id) === x.phone
    : !!P.phone(x.phone) && P.phone(d.phone || d.customer_id) === P.phone(x.phone);
  if (
    match &&
    target &&
    (!d.service_id || !x.network || !customer || String(d.service_id).toLowerCase() === x.network) &&
    (!d.Status || String(d.Status).toLowerCase() === String(d.status).toLowerCase())
  )
    return { state: 'delivered', reason: 'verified_receipt' };
  return { state: 'pending', reason: 'check_vtu_receipt' };
}
async function lookup(x) {
  if (x.provider !== 'VTU 1') return P.call(x.provider, x.ref);
  let t;
  try {
    const b = await Promise.race([
      require('../../API/utils/provider_vtu').requery(x.ref),
      new Promise((_, reject) => {
        t = setTimeout(() => reject(Error('timeout')), 12000);
      }),
    ]);
    return { http: 200, b };
  } catch (e) {
    return { http: Number(e.status) || 0, b: e.body, transport: require('./attempt').reason(e) };
  } finally {
    clearTimeout(t);
  }
}
async function event(c, x, state, reason, r) {
  await c.query(`INSERT INTO ${E}(check_id,event,reason,http,attempt) VALUES($1,$2,$3,$4,$5)`, [
    x.id,
    state,
    reason,
    Number(r?.http) || null,
    x.tries,
  ]);
}
async function retry(c, x, cfg, reason) {
  if (reason === 'provider_processing' && Date.now() - new Date(x.created).getTime() < 7 * 86400000)
    return cfg.delays[x.tries] || 3600;
  if (reason !== 'reference_not_found') return cfg.delays[x.tries] || null;
  const v = await one(
    c,
    `UPDATE ${Q} SET misses=misses+1,missing_since=coalesce(missing_since,now()) WHERE id=$1 RETURNING misses,extract(epoch FROM now()-missing_since)::int age`,
    [x.id],
  );
  // Count and time are both required. They can ONLY trigger escalation, never a credit.
  const limit = cfg.missing_minutes * 60;
  if (v.misses >= cfg.missing_checks && v.age >= limit) return null;
  if (v.misses >= cfg.missing_checks - 1) return Math.max(10, limit - v.age);
  return Math.min(600, cfg.delays[Math.min(v.misses - 1, cfg.delays.length - 1)] || 60);
}
const cents = (v) => {
  const m = String(v ?? '')
    .trim()
    .match(/^(\d{1,12})(?:\.(\d{1,2})0*)?$/);
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : NaN;
};
// Only one journalled invocation, one verified reversal, one unchanged matching debit.
// Some 247API responses omit the target. Only bind these to an API order
// using the exact reference generator from budget_data/airtime, never a client-chosen web ID.
function issuedRef(uid, id) {
  const user =
    String(uid)
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 12) || 'u';
  const tag = require('crypto').createHash('sha1').update(`${uid}:${id}`).digest('hex').slice(0, 10);
  return `${user}-${String(id)
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 28 - user.length)}-${tag}`.toLowerCase();
}
function pairedFailure(b) {
  const text = 'SERVER ERROR. This provider system returned a server error.';
  return b?.response === text && b?.api_response === text;
}
function terminalFailure(x, r, bound = false) {
  if (x.provider === 'VTU 3') {
    const b = r?.b,
      d = b?.data;
    if (
      !['api', 'web'].includes(x.origin) ||
      !['airtime', 'data'].includes(x.kind) ||
      x.blocked ||
      x.seen_success ||
      r?.http !== 200 ||
      b?.status !== 'success' ||
      !x.ref ||
      d?.reference !== x.ref ||
      String(d?.status).toLowerCase() !== 'failed'
    )
      return false;
    const message = [
      b.message,
      b.msg,
      b.response,
      b.api_response,
      d.message,
      d.response,
      d.api_response,
    ].join(' ');
    if (
      /pending|processing|partial|timed? ?out|server error|duplicate|not found|completed|delivered|unknown|revers|queued|cancel.*pending/i.test(
        message,
      ) ||
      /success/i.test([d.message, d.response, d.api_response].join(' '))
    )
      return false;
    if (x.kind === 'data' && /airtime|electric|cable|voucher|recharge/i.test(d.type)) return false;
    if ([d.phoneNumber, b.phoneNumber].some((v) => v != null && P.phone(v) !== P.phone(x.phone)))
      return false;
    if (
      [b, d].some(
        (v) =>
          v.error ||
          (v.code != null && Number(v.code) !== 200) ||
          v.pending ||
          v.delivered ||
          v.pin ||
          v.token ||
          v.units ||
          v.partial ||
          v.success === true ||
          (v.Status && String(v.Status).toLowerCase() !== 'failed'),
      )
    )
      return false;
    if (
      x.kind === 'airtime' &&
      (d.volume || !['airtime', 'vtu', 'share & sell', 'awoof', 'sns'].includes(String(d.type).toLowerCase()))
    )
      return false;
    return (
      !!P.phone(x.phone) &&
      P.phone(d.beneficiary) === P.phone(x.phone) &&
      !!x.network &&
      String(d.network).toLowerCase() === x.network &&
      cents(x.amount) > 0 &&
      cents(d.amount) === cents(x.amount) &&
      history(x, r).reason === 'provider_failed_verify_refund'
    );
  }
  const b = r?.b;
  if (
    x.provider !== 'VTU 2' ||
    !['api', 'web'].includes(x.origin) ||
    !['data', 'airtime'].includes(x.kind) ||
    !b ||
    r.http !== 200 ||
    !x.ref ||
    b['request-id'] !== x.ref ||
    !['fail', 'failed'].includes(b.status) ||
    b.Status !== 'failed' ||
    b.error ||
    b.code != null ||
    b.success === true ||
    b.data != null ||
    b.token ||
    b.pin ||
    b.units ||
    b.partial ||
    b.pending ||
    b.delivered ||
    (b.volume && x.kind !== 'data')
  )
    return false;
  if (
    (!(bound && x.origin === 'api' && pairedFailure(b)) &&
      (b.response !== 'TRANSACTION FAILED' || b.api_response !== 'TRANSACTION FAILED')) ||
    [b.message, b.msg, b.detail].some((t) => t != null && t !== 'TRANSACTION FAILED')
  )
    return false;
  if (
    Object.keys(b).some(
      (k) =>
        ![
          'status',
          'Status',
          'request-id',
          'amount',
          'phone',
          'network',
          'volume',
          'response',
          'api_response',
          'message',
          'msg',
          'new_balance',
          'old_balance',
          'token',
        ].includes(k),
    )
  )
    return false;
  return (
    !x.seen_success &&
    !x.blocked &&
    cents(x.amount) > 0 &&
    cents(b.amount) === cents(x.amount) &&
    !!P.phone(x.phone) &&
    ((bound && b.phone == null) || P.phone(b.phone) === P.phone(x.phone)) &&
    P.nets.includes(x.network) &&
    !!x.network &&
    ((bound && b.network == null) || String(b.network).toLowerCase() === x.network) &&
    history(x, r).reason ===
      (pairedFailure(b) ? 'provider_failed_server_error_verify_refund' : 'provider_failed_verify_refund')
  );
}
async function refund(c, x, r, terminal = false, automatic = false) {
  const vtu =
    x.provider === 'VTU 1' &&
    x.origin === 'api' &&
    !terminal &&
    ['airtime', 'data', 'cable', 'betting'].includes(x.kind);
  const account = vtu && ['cable', 'betting'].includes(x.kind);
  if (
    !['web', 'api'].includes(x.origin) ||
    (!vtu && !['airtime', 'data'].includes(x.kind)) ||
    (!vtu && !['VTU 2', 'VTU 3'].includes(x.provider)) ||
    x.blocked ||
    x.seen_success ||
    (!account && !P.phone(x.phone)) ||
    !x.network ||
    !(cents(x.amount) > 0)
  )
    return false;
  const api = x.origin === 'api',
    b = r.b,
    d = b?.data || {};
  const sparse =
    automatic &&
    terminal &&
    api &&
    x.provider === 'VTU 2' &&
    (pairedFailure(b) || !b.phone || !b.network || (x.kind === 'data' && !b.volume));
  if (
    (terminal ? !terminalFailure(x, r, sparse) : history(x, r).state !== 'reversed') ||
    r.http !== 200 ||
    b.token ||
    d.token ||
    b.pin ||
    d.pin ||
    b.units ||
    d.units ||
    b.partial ||
    d.partial ||
    (!terminal &&
      !['refunded', 'reversed'].includes(String(d.status || b.Status || d.Status || '').toLowerCase())) ||
    (!vtu && !sparse && !String(d.network || b.network || '')) ||
    [b.amount, d.amount].filter((v) => v != null).some((v) => cents(v) !== cents(x.amount)) ||
    (!vtu &&
      [b.network, d.network].some((v) => v != null && String(v).toLowerCase() !== x.network.toLowerCase())) ||
    [b.phone, d.phone, b.beneficiary, d.beneficiary, b.customer_id, d.customer_id].some(
      (v) => v != null && (account ? String(v) !== x.phone : P.phone(v) !== P.phone(x.phone)),
    )
  )
    return false;
  if (!vtu && x.kind === 'data' && (!sparse || b.volume != null)) {
    const size = (s) =>
      String(s || '')
        .toLowerCase()
        .replace(/\s/g, '')
        .match(/\d+(?:\.\d+)?[gm]b/)?.[0];
    if (
      !size(x.product) ||
      size(x.product) !==
        String(d.volume || b.volume || '')
          .replace(/\s/g, '')
          .toLowerCase()
    )
      return false;
  }
  const rows = (await c.query(`SELECT * FROM ${A} WHERE ref=$1 ORDER BY id LIMIT 2`, [x.ref])).rows,
    a = rows[0];
  if (
    rows.length !== 1 ||
    a.origin !== x.origin ||
    a.kind !== x.kind ||
    require('./gateways').canonical(a.provider) !== x.provider ||
    ![
      'timeout',
      'connection_refused',
      'connection_reset',
      'dns_error',
      'transport_error',
      'pending',
      'not_found',
    ].includes(a.outcome) ||
    !a.finished ||
    (sparse && !['pending', 'timeout', 'connection_reset'].includes(a.outcome)) ||
    Date.now() - Date.parse(a.finished) < 120000 ||
    cents(a.cost) !== cents(x.amount) ||
    a.network !== x.network
  )
    return false;
  if ((await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref=$1`, [x.ref])).n !== 1) return false;
  let order,
    ref = x.ref;
  if (api) {
    order = await one(c, `SELECT * FROM public.api_transactions WHERE id=$1 AND uid=$2 FOR UPDATE`, [
      x.source_id,
      x.uid,
    ]);
    const m = order?.meta_data || {};
    if (
      !require('./states').open(order?.status) ||
      order.category !== x.kind ||
      require('./gateways').canonical(m.provider) !== x.provider ||
      (sparse &&
        (issuedRef(order.uid, order.request_id) !== x.ref ||
          String(m.network).toLowerCase() !== x.network ||
          P.phone(m.phone) !== P.phone(x.phone) ||
          (x.kind === 'data' && (!m.plan_name || m.plan_name !== x.product || !m.data_plan)))) ||
      m.provider_request_id !== x.ref ||
      (account ? String(order.customer_id) !== x.phone : P.phone(order.customer_id) !== P.phone(x.phone)) ||
      m.partial_refund ||
      m.refunded_amount ||
      m.partial_refund_amount ||
      m.refund_amount ||
      m.refunded ||
      m.refund_reason ||
      m.fallback_chain_tried?.length > 1 ||
      cents(!vtu && x.kind === 'data' ? m.dispatch_cost : order.amount) !== cents(x.amount)
    )
      return false;
    ref = order.request_id;
    if (
      (
        await one(
          c,
          `SELECT count(*)::int n FROM public.api_transactions WHERE meta_data->>'provider_request_id'=$1`,
          [x.ref],
        )
      ).n !== 1
    )
      return false;
  }
  if (
    await one(c, `SELECT 1 FROM public.transactions WHERE uid=$1 AND request_id=$2`, [
      x.uid,
      'ia3_return_' + x.id,
    ])
  )
    return false;
  const ledger = (
      await c.query('SELECT * FROM public.transactions WHERE uid=$1 AND request_id=$2 FOR UPDATE', [
        x.uid,
        ref,
      ])
    ).rows,
    t = ledger[0];
  if (
    ledger.length !== 1 ||
    t.type !== (api ? x.kind + '_api_debit' : x.kind) ||
    !require('./states').open(t.status) ||
    (!api &&
      (String(t.id) !== x.source_id ||
        t.provider !== x.provider ||
        P.phone(t.phone) !== P.phone(x.phone) ||
        t.extra?.tried_providers?.length > 1 ||
        t.token ||
        t.extra?.refunded ||
        t.extra?.partial_refund ||
        t.extra?.auto_verify?.refunded ||
        (x.kind === 'airtime' && cents(t.amount) !== cents(x.amount)) ||
        (x.kind === 'data' && t.product !== x.product)))
  )
    return false;
  const paid = cents(api ? order.amount_charged : x.kind === 'data' ? t.amount : t.amount_charged);
  if (
    !(paid > 0) ||
    paid !== cents(t.balance_before) - cents(t.balance_after) ||
    (api && (paid !== cents(t.amount) || paid !== cents(order.initial_balance) - cents(order.final_balance)))
  )
    return false;
  if (await one(c, `SELECT 1 FROM cafe_ops.gift_claims_v4 WHERE request_id=$1`, [ref])) return false;
  const value = (paid / 100).toFixed(2),
    proof = await one(
      c,
      `INSERT INTO cafe_ops.engine_returns_v3(ledger,check_id,provider,ref,paid) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING ledger`,
      [t.id, x.id, x.provider, x.ref, value],
    );
  if (!proof) return false;
  const u = await one(
    c,
    `UPDATE public.users SET balance=balance+$1::numeric WHERE uid=$2 AND balance IS NOT NULL RETURNING balance,balance-$1::numeric AS prior`,
    [value, x.uid],
  );
  if (!u) throw Error('wallet unavailable');
  const status = api ? 'refunded-api' : 'refunded';
  await c.query(`UPDATE public.transactions SET status=$1,message=$3,updated_at=now() WHERE id=$2`, [
    status,
    t.id,
    terminal ? 'Verified supplier failure' : 'Verified supplier reversal',
  ]);
  if (api)
    await c.query(
      `UPDATE public.api_transactions SET status='refunded-api',meta_data=meta_data||$1::jsonb,updated_at=now() WHERE id=$2`,
      [
        {
          engine_provider_status: terminal ? 'failed' : 'refunded',
          refund_reason: terminal ? 'verified_terminal_failure' : 'verified_provider_reversal',
          refunded_amount: value,
          resolved_via: 'engine',
          resolved_at: new Date().toISOString(),
        },
        order.id,
      ],
    );
  await c.query(
    `INSERT INTO public.transactions(uid,request_id,transaction_ref,type,status,amount,balance_before,balance_after,message,created_at,updated_at) VALUES($1,$2::text,$2::text,$3,$4,$5,$6,$7,$8,now(),now())`,
    [
      x.uid,
      'ia3_return_' + x.id,
      api ? x.kind + '_api_credit' : 'engine_return',
      api ? 'refunded-api' : 'success',
      value,
      u.prior,
      u.balance,
      (terminal ? 'Provider failure • debit ' : 'Provider reversal • debit ') + t.id,
    ],
  );
  await c.query(`UPDATE ${Q} SET refund_value=$2 WHERE id=$1`, [x.id, value]);
  await c.query(`INSERT INTO ${N}(uid,channel,ref,state,body,payload) VALUES($1,$2,$3,'refunded',$4,$5)`, [
    x.uid,
    x.origin,
    'check' + x.id,
    `Your ${x.kind} payment of ₦${value} was returned to your wallet. Check order history.`,
    { request_id: ref, status, category: x.kind, refunded: true, refunded_amount: value },
  ]);
  return true;
}
module.exports = { terminalFailure, history, lookup, event, retry, refund, A, E };
