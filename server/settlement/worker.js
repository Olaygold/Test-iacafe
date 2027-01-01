'use strict';
const { randomUUID } = require('node:crypto'),
  p = require('./providers'),
  s = require('./store'),
  money = require('./settle');
const native = require('./native'),
  policy = require('./policy');
const routes = Object.values(p.registry).filter((r) => r.parse);
async function set(c, j, state, reason, seconds = null) {
  await c.query(
    `update ia_settle.jobs set state=$3,reason=$4,due=now()+$5::int*interval '1 second',lease=null,expires=null where source=$1 and origin_id=$2`,
    [j.source, j.origin_id, state, reason, seconds],
  );
  await s.audit(c, j, state, { reason, seconds });
}
async function claim(pool, r) {
  return s.tx(pool, async (c) => {
    const ctl = await s.one(
      c,
      `update ia_settle.controls set heartbeat=now() where name=$1 and enabled returning due<=now() ready`,
      [r.id],
    );
    if (!ctl?.ready) return;
    const j = await s.one(
      c,
      `select * from ia_settle.jobs where provider=$1 and ((state in ('queued','waiting') and due<=now()) or (state='checking' and expires<=now())) order by coalesce(expires,due),origin_id limit 1 for update skip locked`,
      [r.id],
    );
    if (!j) return;
    if (j.bound && !policy.enabled(j.provider, j.bound.profile))
      return set(c, j, 'review', 'route_or_account_changed');
    if (j.lease) await s.audit(c, j, 'lease_recovered');
    if (
      j.tries >= r.max &&
      !j.inspect_only &&
      ![
        'still_processing',
        'awaiting_absence_finality',
        'confirm_failure_again',
        'rate_limit',
        'server_error',
        'network_or_timeout',
        'invalid_response',
        'missing_echo',
        'unverified_247_state',
        'unverified_fast_state',
        'unknown_history_source',
        'vtu_review',
        'ck_review',
      ].includes(j.reason)
    )
      return set(c, j, 'review', 'retry_limit');
    const x = await s.get(c, j);
    if (!x || !money.agrees(j, x)) return set(c, j, 'review', 'identity_changed');
    if (!s.open(x.status) && !j.inspect_only) return set(c, j, 'closed', 'already_final');
    if (['airtime', 'data'].includes(x.service)) {
      const blocked = await require('./ownership').legacy(c, j);
      if (blocked) return set(c, j, 'review', blocked);
    }
    const lease = randomUUID();
    await c.query(`update ia_settle.controls set due=now()+$2*interval '1 second' where name=$1`, [
      r.id,
      r.gap,
    ]);
    const work = await s.one(
      c,
      `update ia_settle.jobs set lease=$3,expires=now()+interval '75 seconds',state='checking',due=null,tries=tries+1 where source=$1 and origin_id=$2 returning *`,
      [j.source, j.origin_id, lease],
    );
    await s.audit(c, j, 'verification_started', { attempt: work.tries, lease });
    return work;
  });
}
async function finish(pool, job, raw) {
  let out = raw.issue ? { state: 'review', reason: raw.issue } : p.evidence(job, raw.http, raw.b);
  return s.tx(pool, async (c) => {
    const control = await s.one(
      c,
      `update ia_settle.controls set last_result=$2,due=greatest(due,now()+$3*interval '1 second') where name=$1 returning *`,
      [job.provider, out.reason, Math.min(86400, raw.wait || 0)],
    );
    const j = await s.one(
      c,
      `select *,expires>now() live,first_failure<=now()-interval '10 minutes' mature from ia_settle.jobs where source=$1 and origin_id=$2 for update`,
      [job.source, job.origin_id],
    );
    if (j?.lease !== job.lease || !j.live) return s.audit(c, job, 'stale_result', { out });
    // A generic 404 and a not-found substring never qualify. Only account-specific
    // full negative receipts may progress; unrelated responses break the streak.
    const absence =
      out.reason === 'not_found_unconfirmed' &&
      !j.inspect_only &&
      !j.positive &&
      control?.enabled &&
      s.pilot() &&
      !j.bound?.dashboard && // Admin approval never includes a missing-transaction contract.
      policy.absence(j, raw.http, raw.b);
    const streak = await s.one(
      c,
      `update ia_settle.jobs set
      absence_count=case when $3::text is null then 0 when absence_version is distinct from $3 then 1 when absence_last<=now()-interval '10 minutes' then absence_count+1 else absence_count end,
      absence_first=case when $3 is null then null when absence_version is distinct from $3 then now() else absence_first end,
      absence_last=case when $3 is null then null when absence_version is distinct from $3 or absence_last<=now()-interval '10 minutes' then now() else absence_last end,
      absence_version=$3 where source=$1 and origin_id=$2 returning absence_count,absence_first<=now()-$4::int*interval '1 minute' mature`,
      [j.source, j.origin_id, absence?.version || null, absence?.minutes || 60],
    );
    if (absence) {
      if (streak.absence_count >= 3 && streak.mature)
        out = { ...out, state: 'failed', reason: 'confirmed_absence' };
      else out = { ...out, state: 'retry', reason: 'awaiting_absence_finality' };
    }
    await s.audit(c, j, 'verification_result', out);
    await c.query(
      `update ia_settle.jobs set checked=now(),receipt=$3,positive=positive or $4,inspect_only=false,first_failure=case when $5 then first_failure end where source=$1 and origin_id=$2`,
      [
        j.source,
        j.origin_id,
        out,
        out.state === 'delivered' ||
          s.hint(raw.b) ||
          [out.inner, out.outer].some((k) => /^success(ful)?$/i.test(k || '')),
        out.state === 'failed' && !absence,
      ],
    );
    const hold = (reason) => set(c, j, 'review', reason),
      wait = (why, delay) =>
        j.tries >= p.registry[j.provider].max && why === 'not_found_unconfirmed'
          ? hold('retry_limit:' + why)
          : set(c, j, 'waiting', why, delay);
    if (!control?.enabled || !s.active()) return hold('paused');
    if (j.inspect_only) return hold('lookup_only:' + out.reason);
    const x = await s.get(c, j, true);
    if (!x || !money.agrees(j, x)) return hold('identity_changed');
    if (!s.open(x.status)) return set(c, j, 'closed', 'already_final');
    if (absence && out.state === 'retry') return wait('awaiting_absence_finality', 610);
    if (out.state === 'retry')
      return wait(
        out.reason,
        Math.max(
          out.reason === 'not_found_unconfirmed' ? 300 : 60,
          Math.min(7200, 45 * 2 ** Math.min(j.tries, 8)),
        ),
      );
    if (out.state === 'review') return hold(out.reason);
    if (!j.bound) return set(c, j, 'observed', 'review:' + out.reason);
    if (
      !policy.enabled(j.provider, j.bound.profile) ||
      j.bound.account !== p.account(j.provider) ||
      (!absence && !money.receipt(j, raw.b))
    )
      return hold('receipt_or_scope_unverified');
    const permissions = await require('./finance').permissions(c, j);
    if (!permissions.settle) return hold('settlement_paused');
    if (out.state === 'failed') {
      if (!j.bound.dispatch_returned) return hold('dispatch_unknown');
      if (j.positive || s.hint(raw.b)) return hold('previous_positive_signal');
      if (!permissions.refund) return hold('refund_gate_closed');
      if (!j.mature && !absence) {
        await c.query(
          'update ia_settle.jobs set first_failure=coalesce(first_failure,now()) where source=$1 and origin_id=$2',
          [j.source, j.origin_id],
        );
        return wait('confirm_failure_again', 610);
      }
    }
    await s.audit(c, j, 'settlement_started', { outcome: out.state });
    await c.query('savepoint write_set');
    let result;
    try {
      result = await money.apply(c, j, x, out);
    } catch (e) {
      await c.query('rollback to savepoint write_set');
      await s.audit(c, j, 'settlement_rolled_back', {
        code: /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'guard',
      });
      return hold('settlement_error');
    }
    if (!['complete', 'refunded'].includes(result)) {
      await c.query('rollback to savepoint write_set');
      return hold(result);
    }
    return set(c, j, result, out.reason);
  });
}
async function run(pool, r, transport) {
  const j = await claim(pool, r);
  if (!j) return;
  const raw = await p.lookup(j, transport);
  await finish(pool, j, raw);
}
async function init(pool) {
  await pool.query(
    `select ia_settle_id,absence_count from public.transactions cross join ia_settle.r03_hold cross join ia_settle.jobs limit 0`,
  );
  await pool.query(
    'insert into ia_settle.controls(name) select unnest($1::text[]) on conflict do nothing',
    [routes.map((r) => r.id).concat(Object.keys(native.tasks))],
  );
}
let clock;
function start(pool) {
  if (!s.active()) return;
  if (clock) return clock;
  let busy = false,
    ready = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (!ready) {
        await init(pool);
        ready = true;
      }
      const all = await Promise.allSettled([
        s.scan(pool, 'web'),
        s.scan(pool, 'api'),
        ...routes.map((r) => run(pool, r)),
      ]);
      for (const a of all)
        if (a.status === 'rejected')
          console.error('[Settlement] task failed', a.reason?.code || 'check database');
    } catch (e) {
      console.error('[Settlement] offline', e.code || 'check migration');
    } finally {
      busy = false;
    }
  }
  const lifecycle = require('./lifecycle');
  for (const id of Object.keys(native.tasks))
    lifecycle.register('Specialist: ' + id, 30000, async () => {
      if (ready) await native.run(pool, id);
    });
  clock = setInterval(() => {
    void lifecycle.tick();
    void tick();
  }, 5000);
  clock.unref();
  void tick();
  return clock;
}
module.exports = { init, claim, finish, run, start };
