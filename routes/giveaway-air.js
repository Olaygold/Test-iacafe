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
const air = require('./airtime');
function routes(amount) {
  return air
    .fundedRoutes(amount)
    .map((name) => Object.keys(names).find((k) => names[k] === name))
    .filter(Boolean);
}
function canCheckFast() {
  return (
    (!env('TWOFAST_BASE') || base('TWOFAST_BASE')) &&
    (env('TWOFAST_API_KEY') || env('AMAKSUB_API_KEY'))
  );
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
// Only identify an absent gateway function, not a missing transaction or uncertain downstream result.
function missingFunction(job, http, b) {
  if (
    job.channel !== 'legacy' ||
    http !== 404 ||
    !b ||
    typeof b !== 'object' ||
    Array.isArray(b)
  )
    return false;
  if (
    Object.keys(b).some(
      (k) => !['code', 'message', 'error', 'statusCode'].includes(k),
    )
  )
    return false;
  if (
    b.code != null &&
    !['NOT_FOUND', '404', 'FUNCTION_NOT_FOUND'].includes(String(b.code))
  )
    return false;
  if (b.statusCode != null && Number(b.statusCode) !== 404) return false;
  const messages = [b.message, b.error].filter((x) => x != null);
  return (
    messages.length > 0 &&
    messages.every(
      (m) =>
        typeof m === 'string' &&
        /^(?:(?:requested |edge )?function (?:was )?not found|cannot post \/functions\/v1\/vend-airtime|route not found)\.?$/i.test(
          m.trim(),
        ),
    )
  );
}
function kobo(value) {
  if (!['string', 'number'].includes(typeof value)) return null;
  const m =
    /^(?:(?:₦|NGN|N)\s*)?(\d{1,6}|\d{1,3},\d{3})(?:\.(\d{1,2})0*)?$/i.exec(
      String(value).trim(),
    );
  return m
    ? Number(m[1].replace(',', '')) * 100 + Number((m[2] || '').padEnd(2, '0'))
    : null;
}
function numberOf(v) {
  const t = String(v).trim();
  if (!/^\+?[0-9 ()-]+$/.test(t)) return '';
  return t.replace(/[ ()-]/g, '').replace(/^\+?234/, '0');
}
function facts(b) {
  const d = b?.data || {};
  const status = [b?.status, b?.Status, d.status, d.Status]
    .filter((v) => v != null)
    .map(lower)
    .map((v) =>
      /^(success|successful|completed|delivered|pending|processing|queued|failed|fail|error|rejected|declined|refunded)$/.test(
        v,
      )
        ? v
        : 'other',
    );
  return {
    signals: status,
    amountKobo: [b?.amount, d.amount].filter((v) => v != null).map(kobo),
    faceKobo: [b?.volume, d.volume, b?.face_value, d.face_value]
      .filter((v) => v != null)
      .map(kobo),
  };
}
function classify(job, http, b, history = false, mapped) {
  const waiting = (reason) => ({ kind: 'pending', reason });
  const fail = (reason) => ({ kind: 'retry', reason });
  if (!history && missingFunction(job, http, b))
    return fail('gateway_function_missing');
  if (!history && http === 404) return waiting('http_404_unresolved');
  if (!b || typeof b !== 'object' || Array.isArray(b))
    return waiting('unreadable_response');
  const d = b.data || {},
    statuses = [b.status, b.Status, d.status, d.Status]
      .filter((x) => x != null)
      .map(lower);
  const text = [
      b.message,
      b.msg,
      d.message,
      b.error,
      d.error,
      typeof b.response === 'string' ? b.response : '',
    ]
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
    b.phone_number,
    d.phone_number,
    b.beneficiary,
    d.phone,
    d.beneficiary,
    b.phoneNumber,
    d.phoneNumber,
  ].filter((v) => v != null);
  if (phones.some((x) => numberOf(x) !== job.phone))
    return waiting('different_phone');
  const vtu2 = !history && job.channel === 'vtu2';
  const networks = [b.network, d.network].filter((x) => x != null);
  if (
    vtu2 &&
    networks.some(
      (x) =>
        lower(x) !== job.network && String(x) !== String(at247[job.network]),
    )
  )
    return waiting('different_network');
  const meta = facts(b),
    face = job.face_value * 100;
  if (vtu2 && meta.faceKobo.some((x) => x !== face))
    return waiting('different_amount');
  if (meta.amountKobo.some((x) => x !== face)) {
    // A distinct cost can only be accepted if the receipt separately confirms
    // the denomination, order, beneficiary, network, and the actual price paid.
    const costs = [
      b.amount_charged,
      d.amount_charged,
      b.charged_amount,
      d.charged_amount,
    ]
      .filter((x) => x != null)
      .map(kobo);
    // When the response provides separate wallet totals, their exact change
    // can identify a cost only alongside an explicit matching face value.
    for (const obj of [b, d]) {
      const before = kobo(obj.old_wallet),
        after = kobo(obj.new_wallet);
      if (before != null && after != null) costs.push(before - after);
    }
    const cost = meta.amountKobo[0];
    const matchedCost =
      vtu2 &&
      meta.faceKobo.length > 0 &&
      costs.length > 0 &&
      cost > 0 &&
      cost < face &&
      costs.every((x) => x === cost) &&
      meta.amountKobo.every((x) => x === cost) &&
      phones.length &&
      networks.length &&
      [b['request-id'], b.request_id, d['request-id'], d.request_id].includes(
        job.request_id,
      ) &&
      mapped === 'success' &&
      http === 200;
    if (!matchedCost) return waiting('different_amount');
  }
  if (
    /duplicate|already|pending|processing|timeout|unknown|revers/.test(
      lower(b.code),
    ) ||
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
  const positive =
    statuses.some((s) =>
      ['successful', 'success', 'delivered', 'completed'].includes(s),
    ) ||
    b.success === true ||
    /\b(delivered|completed|successful|success|gifted)\b/.test(text);
  const negative =
    b.success === false ||
    d.success === false ||
    b.error ||
    d.error ||
    statuses.some((s) =>
      ['failed', 'fail', 'error', 'declined', 'rejected', 'refunded'].includes(
        s,
      ),
    ) ||
    /\b(not|unsuccessful|invalid|failed|fail|error|declined|rejected|refunded|insufficient|reversed)\b/.test(
      text,
    );
  if (mapped === 'pending') return waiting('provider_processing');
  if (positive && negative) return waiting('conflicting_response');
  if (
    mapped === 'success' &&
    http >= 200 &&
    http < 300 &&
    !negative &&
    positive &&
    !(code >= 400)
  )
    return { kind: 'delivered', reason: 'provider_success' };
  if (!positive) {
    if ([401, 403].includes(http)) return fail('authentication_rejected');
    if (
      [400, 422].includes(http) &&
      /insufficient (wallet )?balance|invalid (api key|token|credentials)|unauthorized/.test(
        text,
      )
    )
      return fail('provider_rejected');
    if (
      (mapped === 'refunded' ||
        (statuses.length &&
          statuses.every((s) =>
            ['failed', 'refunded', 'rejected', 'declined'].includes(s),
          ))) &&
      (http === 200 || http === 400 || http === 422)
    )
      return fail('confirmed_not_delivered');
  }
  return waiting('unrecognised_result');
}
async function oldHistory(job) {
  try {
    // Only for outstanding version 05 lookups. Never issue a new fast purchase.
    const res = await fetch(fastBase() + '/transaction-history', {
      method: 'POST',
      redirect: 'error',
      timeout: 45000,
      size: 262144,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization:
          'Bearer ' + (env('TWOFAST_API_KEY') || env('AMAKSUB_API_KEY')),
      },
      body: JSON.stringify({ reference: job.request_id }),
    });
    const b = await res.json().catch(() => null);
    return { ...classify(job, res.status, b, true), http: res.status };
  } catch {
    return { kind: 'pending', reason: 'history_unavailable' };
  }
}
function outcomeFor(job, result, e) {
  if (!e) {
    const outcome = classify(
      job,
      result.http,
      result.raw,
      false,
      result.status,
    );
    if (
      outcome.reason === 'provider_unconfirmed' &&
      result.status === 'pending' &&
      result.http < 400
    )
      outcome.reason = 'provider_processing';
    return { ...outcome, http: result.http, ...facts(result.raw) };
  } else {
    if (e.httpStatus)
      return {
        ...classify(job, e.httpStatus, e.body),
        http: e.httpStatus,
        ...facts(e.body),
      };
    const before = [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNREFUSED',
      'NOT_CONFIGURED',
    ].includes(e.code);
    return {
      kind: before ? 'retry' : 'pending',
      reason: before
        ? 'connection_not_established'
        : e.type === 'request-timeout' || e.code === 'ETIMEDOUT'
          ? 'provider_timeout'
          : 'connection_unconfirmed',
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
  async function take(id, requiredProvider) {
    return transaction(pool, async (c) => {
      const row = await one(
        c,
        `SELECT q.*,j.request_id,j.kobo,j.code,e.phone FROM cafe_ops.gift_air_queue_v5 q JOIN cafe_ops.gift_claims_v4 j USING(entry_id) JOIN cafe_ops.entries e ON e.id=q.entry_id AND e.code=j.code WHERE q.entry_id=$1 AND q.due<=now() AND j.stage='sending' AND e.state='checking' AND q.state IN ('queued','retry','pending','sending','checking') FOR UPDATE OF q SKIP LOCKED`,
        [id],
      );
      if (!row) return;
      const check = ['sending', 'checking', 'pending'].includes(row.state);
      const noLegacy =
        Array.isArray(row.events) &&
        row.events.some((x) => x.reason === 'gateway_function_missing');
      const list = routes(row.face_value).filter(
        (k) => !noLegacy || k !== 'legacy',
      );
      if (
        check &&
        (row.channel !== 'fast' || row.checks >= 6 || !canCheckFast())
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
      if (requiredProvider && names[row.channel] !== requiredProvider) return;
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
    const saved = await transaction(pool, async (c) => {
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
      } else if (
        next === 'retry' &&
        (attempts >= 3 ||
          (outcome.reason === 'gateway_function_missing' &&
            !routes(job.face_value).some((k) => k !== 'legacy')))
      ) {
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
        delay = routes(job.face_value).some(
          (k) =>
            k !== channel &&
            !(
              k === 'legacy' &&
              job.events?.some((x) => x.reason === 'gateway_function_missing')
            ),
        )
          ? 0
          : attempts === 1
            ? 5
            : 30;
      } else if (channel === 'fast' && checks < 6) {
        next = 'pending';
        delay = [15, 30, 60, 120, 300, 600][checks];
      } else next = 'held';
      await c.query(
        `UPDATE cafe_ops.gift_air_queue_v5 SET state=$2,reason=$3,events=events||$4::jsonb,changed=now(),due=now()+$5::int*interval '1 second' WHERE entry_id=$1`,
        [id, next, outcome.reason, JSON.stringify([event]), delay],
      );
      return {
        air_state: next,
        reason: outcome.reason,
        again: next === 'retry' && !delay,
      };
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
    return saved;
  }
  const active = new Set();
  async function run(id) {
    if (active.has(id) || active.size >= 6) return;
    active.add(id);
    try {
      for (let i = 0; i < 3; i++) {
        const job = await take(id);
        if (!job) return;
        if (job.check) return await finish(job, await oldHistory(job));
        let current = job,
          saved;
        await air.purchaseAirtimePhase(
          job.request_id,
          job.phone,
          job.network,
          job.face_value,
          {
            provider: names[job.channel],
            async reserveNext(provider) {
              current = await take(id, provider);
              return Boolean(current);
            },
            async record(provider, result, error) {
              if (!current || names[current.channel] !== provider)
                throw Error('Attempt mismatch');
              saved = await finish(current, outcomeFor(current, result, error));
              return saved;
            },
          },
        );
        if (!saved?.again) return saved;
      }
    } catch (e) {
      console.error(
        '[Gift airtime] Queue operation failed',
        e.code || 'unknown',
      );
    } finally {
      active.delete(id);
    }
  }
  async function submit(id) {
    const deadline = Date.now() + 50000;
    const saved = await run(id);
    if (saved) return saved;
    // A recovery scanner or another instance may already own this row. Read only.
    for (;;) {
      const row = await one(
        pool,
        'SELECT state AS air_state,reason FROM cafe_ops.gift_air_queue_v5 WHERE entry_id=$1',
        [id],
      );
      if (
        !row ||
        !['queued', 'sending'].includes(row.air_state) ||
        row.reason === 'delivery_suspended' ||
        Date.now() >= deadline
      )
        return row;
      await new Promise((resolve) => setTimeout(resolve, 750));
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
  return {
    provider,
    enqueue,
    run,
    submit,
    channels: (amount = 100) => routes(amount),
    sweep,
  };
};
