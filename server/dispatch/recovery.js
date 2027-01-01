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
  if (
    reason === 'provider_uncertain' &&
    x.provider === 'VTU 2' &&
    x.origin === 'api' &&
    x.kind === 'data' &&
    Date.now() - new Date(x.created).getTime() < 7 * 86400000
  )
    return Math.min(3600, Math.max(300, cfg.delays[x.tries] || 3600));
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
// Compare the exact difference, not two individually rounded balances. Reject sub-kobo movement.
function delta(before, after) {
  const parse = (v) => {
    const m = String(v ?? '')
      .trim()
      .match(/^(\d{1,12})(?:\.(\d{1,18}))?$/);
    return m ? BigInt(m[1] + (m[2] || '').padEnd(18, '0')) : null;
  };
  const a = parse(before),
    b = parse(after),
    unit = 10n ** 16n;
  return a != null && b != null && a > b && (a - b) % unit === 0n ? Number((a - b) / unit) : NaN;
}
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
// Normalize spelling only, never discard an unknown field or supply a missing status.
function canonicalFailure(x, r) {
  if (
    x.provider !== 'VTU 2' ||
    x.kind !== 'data' ||
    x.origin !== 'api' ||
    r?.http !== 200 ||
    r.b?.['request-id'] !== x.ref
  )
    return r;
  const b = { ...r.b };
  const norm = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v);
  if (!['fail', 'failed'].includes(norm(b.status)) || norm(b.Status) !== 'failed') return r;
  b.status = norm(b.status);
  b.Status = norm(b.Status);
  for (const key of ['response', 'api_response', 'message', 'msg']) {
    if (typeof b[key] === 'string' && /^transaction\s+failed[.]?$/i.test(b[key].trim()))
      b[key] = 'TRANSACTION FAILED';
  }
  return { ...r, b };
}
function pairedFailure(b) {
  const text = 'SERVER ERROR. This provider system returned a server error.';
  return b?.response === text && b?.api_response === text;
}
function terminalFailure(x, r, bound = false, historical = false) {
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
    (historical ? cents(b.amount) > 0 : cents(x.amount) > 0 && cents(b.amount) === cents(x.amount)) &&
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
  return postReturn(c, x, t, order, ref, terminal);
}
// All recovery paths share this one locked wallet posting and unique return record.
async function postReturn(c, x, t, order, ref, terminal, missing = false) {
  const api = x.origin === 'api';
  const paid = cents(api ? order.amount_charged : x.kind === 'data' ? t.amount : t.amount_charged);
  if (
    !(paid > 0) ||
    paid !== delta(t.balance_before, t.balance_after) ||
    (api && (paid !== cents(t.amount) || paid !== delta(order.initial_balance, order.final_balance)))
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
    missing
      ? 'Customer protection: provider could not locate the order'
      : terminal
        ? 'Verified supplier failure'
        : 'Verified supplier reversal',
  ]);
  if (api)
    await c.query(
      `UPDATE public.api_transactions SET status='refunded-api',meta_data=meta_data||$1::jsonb,updated_at=now() WHERE id=$2`,
      [
        {
          engine_provider_status: missing ? 'not_found' : terminal ? 'failed' : 'refunded',
          refund_reason: missing
            ? 'customer_missing_refund'
            : terminal
              ? 'verified_terminal_failure'
              : 'verified_provider_reversal',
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
      (missing
        ? 'Missing order credit • debit '
        : terminal
          ? 'Provider failure • debit '
          : 'Provider reversal • debit ') + t.id,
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
// Legacy data orders predate the purchase journal. Do not invent a supplier cost or
// infer failure from a missing record. Two independent authenticated lookups must
// agree on the exact order, terminal message and supplier price, five minutes apart.
async function historicalFailure(c, x, r, cfg) {
  const journalled = x.amount != null;
  const strict = terminalFailure(x, r, true, !journalled);
  // Once a two-read check has begun, changing the response cannot skip the second proof.
  if (journalled && strict) {
    if (
      x.provider === 'VTU 2' &&
      x.origin === 'api' &&
      x.kind === 'data' &&
      (await one(c, `SELECT 1 FROM ${E} WHERE check_id=$1 AND event='failure_observation'`, [x.id]))
    )
      return { state: 'review', reason: 'conflicting_history' };
    return null;
  }

  if (
    !cfg.verify ||
    !cfg.settle ||
    !cfg.retail_refunds ||
    !cfg.sources.includes('api') ||
    !cfg.gateways.includes('VTU 2') ||
    !['data', 'policy:direct', 'policy:247-terminal'].every((k) => cfg.engine_services.includes(k)) ||
    x.origin !== 'api' ||
    x.provider !== 'VTU 2' ||
    x.kind !== 'data' ||
    x.blocked ||
    x.seen_success ||
    x.late_success ||
    x.refund_value != null
  )
    return null;
  const hold = { state: 'review', reason: 'legacy_order_needs_reconciliation' };
  if (!strict) {
    const issue = require('./receipt').paired(x, r, cents);
    if (issue) {
      x.guard = issue;
      return null;
    }
  }
  const attempts = (
    await c.query(`SELECT *,finished<=now()-interval '2 minutes' AS mature FROM ${A} WHERE ref=$1 LIMIT 2`, [
      x.ref,
    ])
  ).rows;
  if (journalled) {
    const t = attempts[0];
    if (
      attempts.length !== 1 ||
      t.origin !== 'api' ||
      t.kind !== 'data' ||
      require('./gateways').canonical(t.provider) !== x.provider ||
      !t.mature ||
      !['pending', 'timeout', 'connection_reset'].includes(t.outcome) ||
      cents(t.cost) !== cents(x.amount) ||
      String(t.network).toLowerCase() !== x.network
    )
      return { state: 'review', reason: 'purchase_log_conflict' };
  } else if (attempts.length) return hold;
  if ((await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref=$1`, [x.ref])).n !== 1) return hold;
  const events = (
    await c.query(
      `SELECT event,reason,http,created<=now()-interval '5 minutes' AS mature,created>now()-interval '24 hours' AS recent FROM ${E} WHERE check_id=$1 ORDER BY id DESC`,
      [x.id],
    )
  ).rows;
  if (
    events.some(
      (e) =>
        ['matched', 'delivered', 'refunded', 'closed', 'archive_06', 'failed_audit_06'].includes(e.event) ||
        [
          'verified_receipt',
          'success_only_recheck',
          'conflicting_history',
          'verify_delivery_details',
          'reference_mismatch',
          'beneficiary_mismatch',
          'network_mismatch',
          'type_mismatch',
          'volume_mismatch',
          'amount_mismatch',
          'credit_needs_reconciliation',
          'credit_already_recorded',
          'verified_terminal_failure',
          'provider_reversal',
          'late_success',
        ].includes(e.reason),
    )
  )
    return hold;
  const rows = (
    await c.query(
      `SELECT *,created_at<now()-interval '24 hours' AS old FROM public.api_transactions WHERE meta_data->>'provider_request_id'=$1 LIMIT 2 FOR UPDATE`,
      [x.ref],
    )
  ).rows;
  const a = rows[0],
    m = a?.meta_data || {},
    ref = a?.request_id;
  if (
    rows.length !== 1 ||
    (!journalled && !a.old) ||
    !ref ||
    a.uid !== x.uid ||
    String(a.id) !== x.source_id ||
    a.category !== 'data' ||
    !require('./states').open(a.status) ||
    issuedRef(a.uid, ref) !== x.ref ||
    require('./gateways').canonical(m.provider) !== x.provider ||
    (journalled
      ? cents(m.dispatch_cost) !== cents(x.amount)
      : m.dispatch_cost != null && m.dispatch_cost !== '') ||
    (m.provider_response?.['request-id'] != null && m.provider_response['request-id'] !== x.ref) ||
    m.provider_response?.token ||
    m.provider_response?.data?.token ||
    P.phone(a.customer_id) !== P.phone(x.phone) ||
    P.phone(m.phone) !== P.phone(x.phone) ||
    String(m.network).toLowerCase() !== x.network ||
    !m.data_plan ||
    !m.plan_name ||
    m.plan_name !== x.product ||
    m.partial_refund ||
    m.refunded_amount ||
    m.refund_reason ||
    m.partial_refund_amount ||
    m.refund_amount ||
    m.refunded ||
    m.fallback_chain_tried?.length > 1 ||
    m.tried_providers?.length > 1 ||
    m.resolved_at ||
    /success|delivered|completed|refunded|revers/i.test(
      [
        m.engine_provider_status,
        m.provider_response?.Status,
        m.provider_response?.status,
        m.provider_response?.data?.status,
      ].join(' '),
    )
  )
    return hold;
  if (r.b.volume != null) {
    const size = (v) =>
      String(v)
        .toLowerCase()
        .replace(/\s/g, '')
        .match(/\d+(?:\.\d+)?[gm]b/)?.[0];
    if (!size(x.product) || size(x.product) !== size(r.b.volume)) return hold;
  }
  if (
    await one(
      c,
      `SELECT 1 FROM public.transactions WHERE request_id=$1 OR (uid=$2 AND (request_id=$3 OR (transaction_ref IN ($1,$4) AND (type LIKE '%credit%' OR type='engine_return' OR balance_after::numeric>balance_before::numeric)))) LIMIT 1`,
      [x.ref, x.uid, 'ia3_return_' + x.id, ref],
    )
  )
    return hold;
  if (await one(c, `SELECT 1 FROM cafe_ops.engine_returns_v3 WHERE ref=$1 OR check_id=$2`, [x.ref, x.id]))
    return hold;
  const ledger = (
      await c.query(`SELECT * FROM public.transactions WHERE uid=$1 AND request_id=$2 FOR UPDATE`, [
        x.uid,
        ref,
      ])
    ).rows,
    t = ledger[0];
  if (
    ledger.length !== 1 ||
    t.type !== 'data_api_debit' ||
    !require('./states').open(t.status) ||
    t.token ||
    t.extra?.refunded ||
    t.extra?.partial_refund ||
    t.extra?.auto_verify?.refunded ||
    (t.extra?.provider_request_id && t.extra.provider_request_id !== x.ref)
  )
    return hold;
  const value = delta(t.balance_before, t.balance_after);
  if (
    !(value > 0) ||
    value !== cents(t.amount) ||
    value !== cents(a.amount_charged) ||
    value !== delta(a.initial_balance, a.final_balance)
  )
    return { state: 'review', reason: 'debit_amount_not_verified' };
  // Only a digest is stored, never a provider response or wallet balance.
  const tag =
    'legacy_proof_' +
    require('crypto')
      .createHash('sha256')
      .update(
        JSON.stringify([
          x.ref,
          a.id,
          t.id,
          value,
          cents(r.b.amount),
          ...(!strict
            ? [
                r.b.status,
                r.b.Status,
                r.b.response,
                r.b.api_response,
                r.b.msg,
                r.b.message,
                r.b.detail,
                r.b.volume,
                r.b.network,
                r.b.phone,
                attempts[0]?.id,
              ]
            : [r.b.response]),
          x.phone,
          x.product,
          x.network,
          m.data_plan,
        ]),
      )
      .digest('hex')
      .slice(0, 24);
  const proof = events.find((e) => e.reason !== 'confirm_terminal_failure'),
    prev = events[events.indexOf(proof) - 1];
  if (
    prev?.reason === 'confirm_terminal_failure' &&
    prev.http === 200 &&
    proof?.event === 'failure_observation' &&
    proof.recent
  ) {
    if (proof.reason !== tag) return { state: 'review', reason: 'conflicting_history' };
    if (proof.mature && prev.mature)
      return (await postReturn(c, x, t, a, ref, true))
        ? { state: 'refunded', reason: 'verified_terminal_failure' }
        : hold;
  } else await event(c, x, 'failure_observation', tag, r);
  return { state: 'pending', reason: 'confirm_terminal_failure' };
}
module.exports = {
  postReturn,
  cents,
  canonicalFailure,
  delta,
  historicalFailure,
  issuedRef,
  terminalFailure,
  history,
  lookup,
  event,
  retry,
  refund,
  A,
  E,
};
