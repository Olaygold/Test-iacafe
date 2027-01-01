'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const {
  getProvider,
  isProviderConfigured,
} = require('../API/utils/provider_registry');
const key = 'ia_gift_browser';
function reference(uid) {
  const id = String(uid);
  if (!/^[A-Za-z0-9_-]{1,38}$/.test(id))
    throw Object.assign(
      Error('Host ID cannot fit the provider reference limit.'),
      { safe: 409 },
    );
  const stamp = id.length <= 24 ? `${Date.now()}_` : '';
  return `${id}_${stamp}${crypto
    .randomBytes(9)
    .toString('hex')
    .slice(0, Math.min(16, 49 - id.length - stamp.length))}`;
}
function device(req, res) {
  const found = (req.headers.cookie || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(key + '='));
  const value = found?.slice(key.length + 1);
  if (/^[a-f0-9]{48}$/.test(value || '')) return value;
  if (res)
    res.cookie(key, crypto.randomBytes(24).toString('hex'), {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 180 * 86400000,
      path: '/',
    });
  return null;
}
function tag(req, code) {
  const v = device(req);
  return v
    ? crypto
        .createHash('sha256')
        .update(code + ':' + v)
        .digest('hex')
    : null;
}
const auto = (g) => g?.item?.delivery === 'automatic';
module.exports = function ({
  app,
  pool,
  air,
  data,
  nets,
  one,
  must,
  transaction,
  readGift,
  prices,
  requireAdmin,
  sendAdminPage,
  adminDir,
}) {
  const policy = async (db, lock = false) => {
    const p = await one(
      db,
      'SELECT allow_auto,require_browser,max_kobo FROM cafe_ops.gift_policy_v4 WHERE singleton' +
        (lock ? ' FOR SHARE' : ''),
    );
    if (!p)
      throw Object.assign(
        Error('Giveaway settings are not visible to the server.'),
        { safe: 503, code: 'POLICY_NOT_VISIBLE' },
      );
    return p;
  };
  const reserve = (db, code) =>
    one(
      db,
      'SELECT available,total,returned,allocated,reserve_ref FROM cafe_ops.gift_reserves_v4 WHERE code=$1',
      [code],
    );
  const cfg = (p) => ({
    allowAuto: p.allow_auto,
    forceDevice: p.require_browser,
    max: p.max_kobo,
  });
  async function move(c, uid, amount) {
    must(Number.isSafeInteger(amount) && amount !== 0);
    const ref = reference(uid);
    const m = await one(
      c,
      `UPDATE public.users SET balance=balance+$2::numeric/100 WHERE uid=$1 AND balance+$2::numeric/100>=0 AND ($2::numeric>0 OR NOT coalesce(is_locked,false)) RETURNING balance AS after_value,balance-$2::numeric/100 AS before_value`,
      [uid, amount],
    );
    must(m, 'Wallet unavailable or insufficient funds.');
    await c.query(
      `INSERT INTO public.transactions(uid,request_id,type,status,amount,balance_before,balance_after,transaction_ref) VALUES($1,$2,$3,'success',$4::numeric/100,$5,$6,$2)`,
      [
        uid,
        ref,
        amount < 0 ? 'giveaway_reserve' : 'giveaway_return',
        Math.abs(amount),
        m.before_value,
        m.after_value,
      ],
    );
    return ref;
  }
  const airtimeQueue = require('./giveaway-air')({
    pool,
    transaction,
    one,
    must,
    move,
  });
  function providerFor(p) {
    if (p.kind === 'airtime') return airtimeQueue.provider(p.amount);
    must(
      getProvider(p.provider) && isProviderConfigured(p.provider),
      'This data provider is unavailable.',
    );
    return p.provider;
  }
  async function fund(c, g) {
    const pol = await policy(c, true);
    must(pol.allow_auto, 'Automatic delivery is disabled.');
    must(g.item.total <= pol.max_kobo, 'This exceeds the admin reserve limit.');
    for (const p of g.item.groups) providerFor(p);
    const ref = await move(c, g.uid, -g.item.total);
    await c.query(
      `INSERT INTO cafe_ops.gift_reserves_v4(code,host_uid,reserve_ref,total,available) VALUES($1,$2,$3,$4,$4)`,
      [g.code, g.uid, ref, g.item.total],
    );
  }
  async function claim(c, req, g, id, phone, index) {
    const pol = await policy(c, true),
      strict = pol.require_browser || g.item.device || auto(g),
      browser = strict ? tag(req, g.code) : null;
    must(!strict || browser, 'Enable cookies and reopen the invitation.');
    if (browser)
      must(
        !(await one(
          c,
          'SELECT 1 FROM cafe_ops.gift_claims_v4 WHERE code=$1 AND browser_tag=$2',
          [g.code, browser],
        )),
        'This browser has already participated in this giveaway.',
      );
    const p = g.item.groups[index],
      ref = reference(g.uid);
    let provider = p.provider || 'airtime';
    if (auto(g)) {
      must(pol.allow_auto, 'Automatic delivery is temporarily suspended.');
      const host = await one(
        c,
        'SELECT is_locked FROM public.users WHERE uid=$1',
        [g.uid],
      );
      must(host && !host.is_locked, 'Giveaway temporarily unavailable.');
      const fresh = (await prices(c, [p])).groups[0];
      must(
        fresh.provider === p.provider &&
          fresh.providerCode === p.providerCode &&
          fresh.title === p.title,
        'This prize changed. Please contact the host.',
      );
      provider = providerFor(p);
      const r = await c.query(
        `UPDATE cafe_ops.gift_reserves_v4 SET available=available-$3,allocated=allocated+$3 WHERE code=$1 AND host_uid=$2 AND available>=$3 AND closed_at IS NULL`,
        [g.code, g.uid, p.price],
      );
      must(r.rowCount === 1, 'The prize budget is unavailable.');
      await c.query(
        `UPDATE cafe_ops.entries SET state='checking',updated_at=now() WHERE id=$1 AND code=$2`,
        [id, g.code],
      );
    }
    await c.query(
      `INSERT INTO cafe_ops.gift_claims_v4(entry_id,code,browser_tag,request_id,kobo,provider,stage) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        id,
        g.code,
        browser,
        ref,
        p.price,
        provider,
        auto(g) ? 'sending' : 'manual',
      ],
    );
    if (auto(g) && p.kind === 'airtime') await airtimeQueue.enqueue(c, id, p);
    return auto(g) ? { id, ref, provider, p, phone } : null;
  }
  // Transaction already committed. Never repeat an uncertain provider call.
  async function dispatchData({ id, ref, provider, p, phone }) {
    const result = await data.purchaseDataPhase({
      funded: true,
      bypass: false,
      providerName: provider,
      netId: nets[p.network],
      phone,
      providerPlanCode: p.providerCode,
      request_id: ref,
    });
    const { finalStatus, timedOut, providerJson: raw, httpStatus } = result;
    const states = [raw?.status, raw?.data?.status]
      .filter((x) => x != null)
      .map((x) => String(x).trim().toLowerCase());
    const text = [raw?.message, raw?.msg, raw?.data?.message]
      .join(' ')
      .toLowerCase();
    const matches = [
      raw?.request_id,
      raw?.['request-id'],
      raw?.data?.request_id,
      raw?.data?.['request-id'],
    ].every((x) => x == null || x === ref);
    const ambiguous =
      !matches ||
      timedOut ||
      [102, 202, 408, 409, 429].includes(Number(raw?.code)) ||
      /pending|processing|queued|in progress|duplicate|already|timeout|timed out|unknown/.test(
        [...states, text].join(' '),
      );
    const success =
      finalStatus === 'SUCCESS' &&
      !ambiguous &&
      raw?.success !== false &&
      raw?.data?.success !== false &&
      !raw?.error &&
      !raw?.data?.error &&
      states.every((x) =>
        [
          'success',
          'successful',
          'completed',
          'approved',
          'delivered',
          'done',
          'ok',
        ].includes(x),
      ) &&
      !/\b(not|unsuccessful|invalid|failed|error|rejected|refunded|insufficient)\b/.test(
        text,
      );
    const failed =
      finalStatus === 'FAILED' &&
      !ambiguous &&
      states.length > 0 &&
      states.every((x) =>
        ['failed', 'rejected', 'declined', 'refunded'].includes(x),
      ) &&
      raw?.success !== true &&
      raw?.data?.success !== true &&
      !/success|delivered|completed/.test(text);
    const reason = success
      ? 'provider_success'
      : failed
        ? 'confirmed_not_delivered'
        : timedOut
          ? 'provider_timeout'
          : matches &&
              (states.some((x) =>
                ['processing', 'pending', 'queued'].includes(x),
              ) ||
                Number(raw?.code) === 202)
            ? 'provider_processing'
            : !raw
              ? 'connection_unconfirmed'
              : 'unrecognised_result';
    console.log('[Gift data]', reason, httpStatus || '');
    return transaction(pool, async (c) => {
      const locked = await one(
        c,
        `SELECT code,kobo FROM cafe_ops.gift_claims_v4 WHERE entry_id=$1 AND stage='sending' FOR UPDATE`,
        [id],
      );
      if (!locked) return null;
      let back = null;
      if (failed) {
        const r = await one(
          c,
          'UPDATE cafe_ops.gift_reserves_v4 SET allocated=allocated-$2,returned=returned+$2 WHERE code=$1 AND allocated>=$2 RETURNING host_uid',
          [locked.code, locked.kobo],
        );
        must(r, 'Reserve mismatch.');
        back = await move(c, r.host_uid, locked.kobo);
      }
      const stage = success ? 'delivered' : failed ? 'returned' : 'sending';
      await c.query(
        `UPDATE cafe_ops.gift_claims_v4 SET stage=$2,return_ref=$3,evidence=$4,resolved_at=CASE WHEN $2<>'sending' THEN now() END WHERE entry_id=$1`,
        [id, stage, back, reason],
      );
      if (success || failed)
        await c.query(
          `UPDATE cafe_ops.entries SET state=$2,updated_at=now() WHERE id=$1`,
          [id, success ? 'delivered' : 'failed'],
        );
      return { stage, reason };
    });
  }
  async function start(job) {
    if (!job) return null;
    try {
      return job.p.kind === 'airtime'
        ? await airtimeQueue.submit(job.id)
        : await dispatchData(job);
    } catch (e) {
      console.error(
        '[Gift result] Could not persist status',
        e.code || 'unknown',
      );
      return null;
    }
  }
  // Call only with gift row locked. Allocated amounts include pending provider work.
  async function close(c, g) {
    if (!auto(g)) return;
    const r = await one(
      c,
      `SELECT available FROM cafe_ops.gift_reserves_v4 WHERE code=$1 AND host_uid=$2 AND closed_at IS NULL FOR UPDATE`,
      [g.code, g.uid],
    );
    must(r, 'Reserve mismatch. Contact support.');
    const ref = r.available ? await move(c, g.uid, r.available) : null;
    await c.query(
      `UPDATE cafe_ops.gift_reserves_v4 SET returned=returned+available,available=0,close_ref=$2,closed_at=now() WHERE code=$1`,
      [g.code, ref],
    );
  }
  async function expire() {
    const due = await pool.query(
      `SELECT g.code FROM cafe_ops.gifts g JOIN cafe_ops.gift_reserves_v4 r ON r.code=g.code WHERE NOT g.closed AND g.ends<=now() AND r.closed_at IS NULL ORDER BY g.ends LIMIT 100`,
    );
    for (const row of due.rows) {
      try {
        await transaction(pool, async (c) => {
          const g = await readGift(c, row.code, true);
          if (!g || g.closed || !g.expired || !auto(g)) return;
          await close(c, g);
          await c.query('UPDATE cafe_ops.gifts SET closed=true WHERE code=$1', [
            row.code,
          ]);
        });
      } catch {
        console.error('[Giveaway] Expiry settlement needs review.');
      }
    }
  }
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await expire();
    } catch {
      console.error('[Giveaway] Check reserve migration or expiry connection.');
    } finally {
      busy = false;
    }
  }
  if(require('../server/settlement/store').active())require('../server/settlement/lifecycle').register('Giveaway reserves',60000,tick);else setInterval(tick,60000).unref();
  app.get('/api/giveaways/options', async (req, res) => {
    device(req, res);
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ success: true, data: cfg(await policy(pool)) });
    } catch (error) {
      const code = String(error.code || 'UNKNOWN');
      const hint =
        {
          '42P01': 'table missing or wrong project',
          '3F000': 'schema missing',
          42501: 'database permission denied',
          42703: 'column mismatch',
          POLICY_NOT_VISIBLE: 'settings row absent or hidden by RLS',
          '28P01': 'database connection refused',
          53300: 'connection limit',
          ETIMEDOUT: 'database timeout',
          ECONNREFUSED: 'database not reachable',
        }[code] || 'check database connection and deployment';
      const trace = crypto.randomBytes(5).toString('hex');
      console.error(
        '[Giveaway options]',
        trace,
        /^[A-Z0-9_]{3,30}$/.test(code) ? code : 'UNKNOWN',
        hint,
      );
      res.status(503).json({
        message: `Giveaway settings unavailable. Support reference: ${trace}`,
      });
    }
  });
  // Same server pool as the failing route. No writes and no customer data.
  app.get('/api/admin/giveaway-readiness', requireAdmin, async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tests = {
      airtimeQueue:
        'SELECT entry_id,state,attempts,checks,channel,reason,due FROM cafe_ops.gift_air_queue_v5 LIMIT 0',
      policy:
        'SELECT singleton,allow_auto,require_browser,max_kobo FROM cafe_ops.gift_policy_v4 WHERE singleton',
      reserves:
        'SELECT code,host_uid,reserve_ref,total,available,allocated,returned,closed_at,close_ref FROM cafe_ops.gift_reserves_v4 LIMIT 0',
      claims:
        'SELECT entry_id,code,browser_tag,request_id,kobo,provider,stage,return_ref,created_at,resolved_at,resolved_by,evidence FROM cafe_ops.gift_claims_v4 LIMIT 0',
      gifts:
        'SELECT code,uid,nonce,mode,item,slots,unit,ends,closed,created_at FROM cafe_ops.gifts LIMIT 0',
      entries:
        'SELECT id,code,phone,state,participant_uid,evidence,updated_at FROM cafe_ops.entries LIMIT 0',
    };
    const report = {
      version: '09',
      airtimeRoutes: airtimeQueue.channels(),
      airtimeRoutes50: airtimeQueue.channels(50),
      tables: {},
    };
    for (const [key, sql] of Object.entries(tests)) {
      try {
        const r = await pool.query(sql);
        report.tables[key] =
          key === 'policy' && !r.rows.length
            ? 'ROW_MISSING_OR_FILTERED'
            : 'READ_OK';
      } catch (err) {
        report.tables[key] = /^[A-Z0-9_]{3,30}$/.test(err.code || '')
          ? err.code
          : 'CONNECTION_OR_QUERY_ERROR';
        if (!['42P01', '42501', '42703', '3F000'].includes(err.code)) break;
      }
    }
    try {
      const checks =
        await pool.query(`SELECT c.relname AS name,pg_catalog.row_security_active(c.oid) AS rls_filters_server,
        has_table_privilege(c.oid,'SELECT') AS can_read,has_table_privilege(c.oid,'INSERT') AS can_insert,has_table_privilege(c.oid,'UPDATE') AS can_update
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='cafe_ops' AND c.relname IN ('gift_policy_v4','gift_claims_v4','gift_reserves_v4','gift_air_queue_v5','gifts','entries') ORDER BY c.relname`);
      report.permissions = checks.rows;
    } catch {
      report.permissions = 'NOT_AVAILABLE';
    }
    res.json(report);
  });
  const admin = '/api/admin/giveaway-settings';
  app.get('/admin/giveaways', requireAdmin, (_, res) =>
    sendAdminPage(res, path.join(adminDir, 'giveaways.html')),
  );
  app.get(admin, requireAdmin, async (_, res) => {
    try {
      const list = await pool.query(
        `SELECT j.request_id,j.provider,j.kobo,coalesce(q.state,j.stage) AS stage,j.created_at,coalesce(q.reason,CASE WHEN j.evidence IN ('provider_timeout','provider_processing','connection_unconfirmed','unrecognised_result') THEN j.evidence END) AS reason,q.attempts,q.channel,q.face_value,q.events -> (-1) ->>'http' AS http,q.events -> (-1) ->'signals' AS signals,q.events -> (-1) ->'amountKobo' AS amount_kobo,q.events -> (-1) ->'faceKobo' AS face_kobo,
        ((q.state IS NULL OR q.state='held') AND coalesce(q.changed,j.created_at)<now()-interval '10 minutes') AS ready
        FROM cafe_ops.gift_claims_v4 j LEFT JOIN cafe_ops.gift_air_queue_v5 q ON q.entry_id=j.entry_id
        WHERE j.stage IN ('sending','review') ORDER BY j.created_at LIMIT 100`,
      );
      res.json({
        ...cfg(await policy(pool)),
        list: list.rows,
        airtimeRoutes: airtimeQueue.channels(),
        airtimeRoutes50: airtimeQueue.channels(50),
      });
    } catch {
      res
        .status(503)
        .json({ message: 'Check the giveaway migration and server grants.' });
    }
  });
  app.post(admin, requireAdmin, async (req, res) => {
    try {
      must(
        req.get('X-IA-Gift') === '4' &&
          req.is('application/json') &&
          (!req.get('origin') ||
            new URL(req.get('origin')).host === req.get('host')),
        'Refresh first.',
        403,
      );
      const b = req.body,
        actor = req.session.admin.email;
      if (b.action === 'settings') {
        must(
          typeof b.allowAuto === 'boolean' &&
            typeof b.forceDevice === 'boolean' &&
            Number.isInteger(b.max) &&
            b.max >= 100 &&
            b.max <= 100000000,
          'Limit must be ₦1–₦1,000,000.',
        );
        await pool.query(
          'UPDATE cafe_ops.gift_policy_v4 SET allow_auto=$1,require_browser=$2,max_kobo=$3,edited_at=now(),edited_by=$4 WHERE singleton',
          [b.allowAuto, b.forceDevice, b.max, actor],
        );
      } else {
        must(
          ['delivered', 'returned'].includes(b.action) &&
            typeof b.proof === 'string' &&
            b.proof.trim().length >= 8 &&
            b.proof.length <= 180,
          'Enter the provider verification reference.',
        );
        await transaction(pool, async (c) => {
          const j = await one(
            c,
            `SELECT j.* FROM cafe_ops.gift_claims_v4 j WHERE j.request_id=$1 AND j.stage IN ('sending','review') AND j.created_at<now()-interval '10 minutes' AND NOT EXISTS (SELECT 1 FROM cafe_ops.gift_air_queue_v5 q WHERE q.entry_id=j.entry_id AND (q.state<>'held' OR q.changed>=now()-interval '10 minutes')) FOR UPDATE OF j`,
            [b.ref],
          );
          must(j, 'Already resolved or too recent.');
          await c.query(
            `UPDATE cafe_ops.gift_air_queue_v5 SET state=$2,changed=now(),reason='provider_verified' WHERE entry_id=$1 AND state='held'`,
            [j.entry_id, b.action],
          );
          let back = null;
          if (b.action === 'returned') {
            const reserve = await one(
              c,
              'UPDATE cafe_ops.gift_reserves_v4 SET allocated=allocated-$2, returned=returned+$2 WHERE code=$1 AND allocated>=$2 RETURNING host_uid',
              [j.code, j.kobo],
            );
            must(reserve, 'Reserve mismatch.');
            back = await move(c, reserve.host_uid, j.kobo);
          }
          await c.query(
            'UPDATE cafe_ops.gift_claims_v4 SET stage=$2,return_ref=$3,resolved_by=$4,evidence=$5,resolved_at=now() WHERE entry_id=$1',
            [j.entry_id, b.action, back, actor, b.proof.trim()],
          );
          await c.query(
            'UPDATE cafe_ops.entries SET state=$2,updated_at=now() WHERE id=$1',
            [j.entry_id, back ? 'failed' : 'delivered'],
          );
        });
      }
      res.json({ success: true });
    } catch (e) {
      res.status(e.safe || 500).json({
        message: e.safe ? e.message : 'Operation not confirmed. Refresh first.',
      });
    }
  });
  return {
    fund,
    claim,
    start,
    close,
    device,
    policy,
    reserve,
    auto,
    reference,
    expire,
  };
};
