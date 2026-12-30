'use strict';
// Funded airtime only. No wallet debit, no use of customer sessions, no legacy replays.
const fetch = require('node-fetch');
const env = (k) => String(process.env[k] || '').trim();
const at247 = { mtn: 1, glo: 2, '9mobile': 3, airtel: 4 },
  atFast = { mtn: 1, airtel: 2, glo: 3, '9mobile': 4 };
const names = { legacy: 'VTU 3', fast: 'VTU 3', vtu2: 'VTU 2', vtu1: 'VTU 1' };
function base(key) {
  try {
    const u = new URL(env(key));
    return u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash
      ? u.href.replace(/\/+$/, '')
      : '';
  } catch {
    return '';
  }
}
function fastBase() {
  return base('TWOFAST_BASE') || 'https://2fast.com.ng/api';
}
function routes(amount) {
  const configured = (
    env('AIRTIME_DEFAULT_PROVIDER') || 'amaksub'
  ).toLowerCase();
  const first =
    configured === 'amaksub'
      ? env('TWOFAST_API_KEY')
        ? ['fast', 'legacy', 'vtu2', 'vtu1']
        : ['legacy', 'fast', 'vtu2', 'vtu1']
      : configured === 'vtu1' || (configured !== 'vtu2' && amount < 100)
        ? ['vtu1', 'vtu2']
        : ['vtu2', 'vtu1'];
  const legacy = base('AMAKSUB_BASE');
  const ok = {
    legacy:
      legacy && !/2fast\.com\.ng/i.test(legacy) && env('AMAKSUB_CONTRACT_ID'),
    fast:
      (!env('TWOFAST_BASE') || base('TWOFAST_BASE')) &&
      (env('TWOFAST_API_KEY') || env('AMAKSUB_API_KEY')),
    vtu2: env('A247_API_KEY') || env('API_247_API_KEY'),
    vtu1: env('VTU_TOKEN'),
  };
  return first.filter((k) => ok[k]);
}
function channelFor(list, previous) {
  return previous && list.includes(previous)
    ? list[(list.indexOf(previous) + 1) % list.length]
    : list[0];
}
const lower = (x) =>
  String(x ?? '')
    .trim()
    .toLowerCase();
function classify(job, http, b, history = false) {
  const waiting = (reason) => ({ kind: 'pending', reason });
  const fail = (reason) => ({ kind: 'retry', reason });
  if (!b || typeof b !== 'object' || Array.isArray(b))
    return waiting('unreadable_response');
  const d = b.data || {},
    statuses = [b.status, b.Status, d.status, d.Status]
      .filter((x) => x != null)
      .map(lower);
  const text = [b.message, b.msg, d.message, b.error, d.error]
      .map(lower)
      .join(' '),
    code = Number(b.code);
  const refs = [
    b['request-id'],
    b.request_id,
    b.reference,
    d.reference,
    d['request-id'],
    d.request_id,
  ].filter((x) => x != null);
  if (
    [b.networkId, d.networkId].some(
      (x) =>
        x != null &&
        Number(x) !== (job.channel === 'vtu2' ? at247 : atFast)[job.network],
    )
  )
    return waiting('different_network');
  if (refs.some((v) => String(v) !== job.request_id))
    return waiting('different_reference');
  const phones = [
    b.phone,
    d.phone,
    d.beneficiary,
    b.phoneNumber,
    d.phoneNumber,
  ].filter((v) => v != null);
  if (phones.some((x) => String(x).replace(/^\+?234/, '0') !== job.phone))
    return waiting('different_phone');
  if (
    [b.amount, d.amount].some((v) => v != null && Number(v) !== job.face_value)
  )
    return waiting('different_amount');
  if (
    b.pending ||
    d.pending ||
    http >= 500 ||
    [202, 408, 409, 429].includes(http) ||
    [102, 202, 408, 409, 429].includes(code) ||
    code >= 500 ||
    statuses.some((s) =>
      /pending|processing|queued|initiated|unknown/.test(s),
    ) ||
    /duplicate|already|not found|not yet|accepted for|queued|pending|processing|timeout|timed out|in progress/.test(
      text,
    )
  )
    return waiting('provider_unconfirmed');
  if (history) {
    if (
      http !== 200 ||
      b.success === false ||
      lower(b.status) !== 'success' ||
      d.reference !== job.request_id ||
      !d.beneficiary ||
      Number(d.amount) !== job.face_value ||
      lower(d.network) !== job.network ||
      !['airtime', 'vtu', 'share & sell', 'awoof'].includes(lower(d.type))
    )
      return waiting('no_matching_receipt');
    if (
      ['successful', 'success', 'delivered', 'completed'].includes(
        lower(d.status),
      )
    )
      return { kind: 'delivered', reason: 'history_verified' };
    if (lower(d.status) === 'refunded' && job.attempts === 1)
      return fail('history_refunded');
    return waiting('history_inconclusive');
  }
  const success = ['success', 'successful', 'delivered', 'completed'];
  const positive =
    statuses.some((x) => success.includes(x)) ||
    b.success === true ||
    /\b(delivered|completed|successful|success|gifted)\b/.test(text);
  const negative =
    b.success === false ||
    !!b.error ||
    !!d.error ||
    d.success === false ||
    statuses.some((x) =>
      ['failed', 'fail', 'error', 'rejected', 'refunded'].includes(x),
    ) ||
    /\b(not|unsuccessful|invalid|failed|fail|error|rejected|refunded|insufficient)\b/.test(
      text,
    );
  if (positive && negative) return waiting('conflicting_response');
  if (
    http >= 200 &&
    http < 300 &&
    !negative &&
    !(code >= 400) &&
    (!Number.isFinite(code) || code === 0 || code === 200 || code === 201)
  ) {
    if (
      (statuses.length && statuses.every((s) => success.includes(s))) ||
      (job.channel === 'vtu1' &&
        !statuses.length &&
        (b.code == null || lower(b.code) === 'success') &&
        /\bcompleted\b/.test(text))
    )
      return { kind: 'delivered', reason: 'provider_success' };
  }
  if (!positive && !history && !b.error?.pending && !d.pending && !b.pending) {
    if ([401, 403].includes(http)) return fail('authentication_rejected');
    if (
      [400, 422].includes(http) &&
      /insufficient (wallet )?balance|invalid (api key|token|credentials)|unauthorized/.test(
        text,
      )
    )
      return fail('provider_rejected');
    if (
      refs.length &&
      statuses.length &&
      statuses.every((s) => ['failed', 'refunded', 'rejected'].includes(s))
    )
      return fail('confirmed_not_delivered');
  }
  return waiting('unrecognised_result');
}
async function send(job, history = false) {
  const { network, face_value: amount, phone, request_id: ref, channel } = job;
  let url,
    body,
    headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  if (channel === 'fast') {
    url = fastBase() + (history ? '/transaction-history' : '/airtime');
    headers.Authorization =
      'Bearer ' + (env('TWOFAST_API_KEY') || env('AMAKSUB_API_KEY'));
    body = history
      ? { reference: ref }
      : {
          networkId: atFast[network],
          phoneNumber: phone,
          amount,
          reference: ref,
          type:
            network === 'mtn' ? env('AMAKSUB_AIRTIME_TYPE') || 'VTU' : 'VTU',
        };
  } else if (history) return { kind: 'pending', reason: 'no_status_adapter' };
  else if (channel === 'legacy') {
    url = base('AMAKSUB_BASE') + '/functions/v1/vend-airtime';
    headers['x-contract-id'] = env('AMAKSUB_CONTRACT_ID');
    headers['User-Agent'] = 'devapi/amaksub/1.0';
    body = {
      networkId: String(atFast[network]),
      amount: String(amount),
      phoneNumber: phone,
      reference: ref,
    };
  } else if (channel === 'vtu2') {
    url = 'https://247api.com.ng/api/airtime';
    const scheme =
      env('A247_AIRTIME_AUTH') === 'Token' ||
      (!env('A247_API_KEY') && env('API_247_API_KEY'))
        ? 'Token'
        : 'Bearer';
    headers.Authorization =
      scheme + ' ' + (env('A247_API_KEY') || env('API_247_API_KEY'));
    body = {
      network: at247[network],
      phone,
      amount: String(amount),
      plan_type: 'VTU',
      'request-id': ref,
      bypass: false,
    };
  } else if (channel === 'vtu1') {
    url = 'https://vtu.ng/wp-json/api/v2/airtime';
    headers.Authorization = 'Bearer ' + env('VTU_TOKEN');
    body = { request_id: ref, phone, service_id: network, amount };
  } else return { kind: 'pending', reason: 'unknown_adapter' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      timeout: 45000,
      size: 262144,
      headers,
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    let b;
    try {
      b = JSON.parse(raw);
    } catch {
      b = null;
    }
    const outcome = classify(job, res.status, b, history);
    return { ...outcome, http: res.status };
  } catch (e) {
    const before = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(e.code);
    return {
      kind: !history && before ? 'retry' : 'pending',
      reason: before ? 'connection_not_established' : 'connection_unconfirmed',
    };
  }
}
module.exports = function ({ pool, transaction, one, must, move }) {
  function provider(amount) {
    const available = routes(amount);
    must(
      available.length,
      'No complete airtime connection is configured. Contact support.',
      503,
    );
    return names[available[0]];
  }
  async function enqueue(c, id, p) {
    await c.query(
      'INSERT INTO cafe_ops.gift_air_queue_v5(entry_id,network,face_value) VALUES($1,$2,$3)',
      [id, p.network, p.amount],
    );
  }
  // Lock and commit the dispatch marker before any network call. A crash after
  // that point may require confirmation; an expired lease is NOT proof of failure.
  async function take(id) {
    return transaction(pool, async (c) => {
      const row = await one(
        c,
        `SELECT q.*,j.request_id,j.kobo,j.code,e.phone FROM cafe_ops.gift_air_queue_v5 q JOIN cafe_ops.gift_claims_v4 j USING(entry_id) JOIN cafe_ops.entries e ON e.id=q.entry_id AND e.code=j.code WHERE q.entry_id=$1 AND q.due<=now() AND j.stage='sending' AND e.state='checking' AND q.state IN ('queued','retry','pending','sending','checking') FOR UPDATE OF q SKIP LOCKED`,
        [id],
      );
      if (!row) return;
      const check = ['sending', 'checking', 'pending'].includes(row.state);
      const list = routes(row.face_value);
      if (
        check &&
        (row.channel !== 'fast' || row.checks >= 6 || !list.includes('fast'))
      ) {
        await c.query(
          `UPDATE cafe_ops.gift_air_queue_v5 SET state='held',changed=now(),reason=CASE WHEN state='sending' THEN 'interrupted_after_dispatch' ELSE reason END WHERE entry_id=$1`,
          [id],
        );
        return;
      }
      if (
        !check &&
        (!list.length ||
          !(await one(
            c,
            `SELECT 1 FROM cafe_ops.gift_policy_v4 WHERE singleton AND allow_auto`,
          )))
      ) {
        await c.query(
          `UPDATE cafe_ops.gift_air_queue_v5 SET reason='delivery_suspended',due=now()+interval '1 minute' WHERE entry_id=$1`,
          [id],
        );
        return;
      }
      if (!check) row.channel = channelFor(list, row.channel);
      const state = check ? 'checking' : 'sending';
      await c.query(
        `UPDATE cafe_ops.gift_air_queue_v5 SET state=$2,channel=$3,attempts=attempts+$4,checks=checks+$5,changed=now(),due=now()+interval '2 minutes' WHERE entry_id=$1`,
        [id, state, row.channel, check ? 0 : 1, check ? 1 : 0],
      );
      await c.query(
        `UPDATE cafe_ops.gift_claims_v4 SET provider=$2 WHERE entry_id=$1 AND stage='sending'`,
        [id, names[row.channel]],
      );
      return {
        ...row,
        check,
        attempts: row.attempts + (check ? 0 : 1),
        checks: row.checks + (check ? 1 : 0),
      };
    });
  }
  async function finish(job, outcome) {
    const { entry_id: id, attempts, checks, check, channel } = job;
    const event = {
      channel,
      attempts,
      checks,
      at: new Date().toISOString(),
      ...outcome,
    };
    await transaction(pool, async (c) => {
      const current = await one(
        c,
        `SELECT q.entry_id FROM cafe_ops.gift_air_queue_v5 q JOIN cafe_ops.gift_claims_v4 j USING(entry_id) WHERE q.entry_id=$1 AND q.state=$2 AND attempts=$3 AND checks=$4 AND j.stage='sending' FOR UPDATE OF q,j`,
        [id, check ? 'checking' : 'sending', attempts, checks],
      );
      if (!current) return;
      let next = outcome.kind,
        delay = 0;
      if (next === 'delivered') {
        await c.query(
          `UPDATE cafe_ops.gift_claims_v4 SET stage='delivered',resolved_at=now() WHERE entry_id=$1`,
          [id],
        );
        await c.query(
          `UPDATE cafe_ops.entries SET state='delivered',updated_at=now() WHERE id=$1`,
          [id],
        );
      } else if (next === 'retry' && attempts >= 3) {
        const r = await one(
          c,
          'UPDATE cafe_ops.gift_reserves_v4 SET allocated=allocated-$2,returned=returned+$2 WHERE code=$1 AND allocated>=$2 RETURNING host_uid',
          [job.code, job.kobo],
        );
        must(r, 'Reserve mismatch.');
        const ref = await move(c, r.host_uid, job.kobo);
        await c.query(
          `UPDATE cafe_ops.gift_claims_v4 SET stage='returned',return_ref=$2,resolved_at=now(),resolved_by='automatic',evidence=$3 WHERE entry_id=$1`,
          [id, ref, outcome.reason],
        );
        await c.query(
          `UPDATE cafe_ops.entries SET state='failed',updated_at=now() WHERE id=$1`,
          [id],
        );
        next = 'returned';
      } else if (next === 'retry') {
        delay = attempts === 1 ? 5 : 30;
      } else if (channel === 'fast' && checks < 6) {
        next = 'pending';
        delay = [15, 30, 60, 120, 300, 600][checks];
      } else next = 'held';
      await c.query(
        `UPDATE cafe_ops.gift_air_queue_v5 SET state=$2,reason=$3,events=events||$4::jsonb,changed=now(),due=now()+$5::int*interval '1 second' WHERE entry_id=$1`,
        [id, next, outcome.reason, JSON.stringify([event]), delay],
      );
    });
    console.log(
      '[Gift airtime]',
      channel,
      'attempt',
      attempts,
      'checks',
      checks,
      outcome.reason,
      outcome.http || '',
    );
  }
  const active = new Set();
  async function run(id) {
    if (active.has(id) || active.size >= 6) return;
    active.add(id);
    try {
      const job = await take(id);
      if (job) await finish(job, await send(job, job.check));
    } catch (e) {
      console.error(
        '[Gift airtime] Queue operation failed',
        e.code || 'unknown',
      );
    } finally {
      active.delete(id);
    }
  }
  let scanning = false;
  async function sweep() {
    if (scanning || active.size >= 6) return;
    scanning = true;
    try {
      const r = await pool.query(
        `SELECT entry_id FROM cafe_ops.gift_air_queue_v5 WHERE state IN ('queued','retry','pending','sending','checking') AND due<=now() ORDER BY due LIMIT 6`,
      );
      for (const row of r.rows) void run(row.entry_id);
    } catch (e) {
      console.error('[Gift airtime] Queue unavailable', e.code || 'unknown');
    } finally {
      scanning = false;
    }
  }
  setInterval(sweep, 5000).unref();
  return { provider, enqueue, run, channels: () => routes(100), sweep };
};
