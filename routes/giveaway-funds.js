'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const {
  getProvider,
  isProviderConfigured,
  mapNetwork,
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
function confirmed(raw) {
  const values = [raw?.status, raw?.data?.status]
    .filter((x) => x != null)
    .map((x) => String(x).toLowerCase().trim());
  return (
    raw?.success !== false &&
    ![102, 202].includes(Number(raw?.code)) &&
    !(Number(raw?.code) >= 400) &&
    values.length > 0 &&
    values.every((s) =>
      ['success', 'successful', 'completed', 'delivered'].includes(s),
    )
  );
}
module.exports = function ({
  app,
  pool,
  air,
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
    must(p, 'Giveaway policy is unavailable. Contact support.', 503);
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
  function providerFor(p) {
    if (p.kind === 'airtime') return air.fundedProvider(p.amount);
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
    return auto(g) ? { id, ref, provider, p, phone } : null;
  }
  // Transaction already committed. Never repeat an uncertain provider call.
  async function dispatch(job) {
    if (!job) return;
    const { id, ref, provider, p, phone } = job;
    let timer,
      ok = false;
    try {
      const result = await Promise.race([
        p.kind === 'airtime'
          ? air.sendFunded(provider, ref, phone, p.network, p.amount)
          : getProvider(provider).buyData({
              network: mapNetwork(provider, nets[p.network]),
              phone,
              data_plan: p.providerCode,
              request_id: ref,
              bypass: false,
            }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('timeout')), 30000);
        }),
      ]);
      ok = confirmed(result);
    } catch {
    } finally {
      clearTimeout(timer);
    }
    await transaction(pool, async (c) => {
      const r = await c.query(
        `UPDATE cafe_ops.gift_claims_v4 SET stage=$2,resolved_at=CASE WHEN $2='delivered' THEN now() END WHERE entry_id=$1 AND stage='sending'`,
        [id, ok ? 'delivered' : 'review'],
      );
      if (ok && r.rowCount)
        await c.query(
          `UPDATE cafe_ops.entries SET state='delivered',updated_at=now() WHERE id=$1 AND state='checking'`,
          [id],
        );
    });
  }
  function start(job) {
    if (job)
      dispatch(job).catch(() =>
        console.error('[Giveaway] Unconfirmed dispatch; review required.'),
      );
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
  const expiry = setInterval(tick, 60000);
  expiry.unref();
  app.get('/api/giveaways/options', async (req, res) => {
    device(req, res);
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ success: true, data: cfg(await policy(pool)) });
    } catch {
      res
        .status(503)
        .json({ message: 'Install giveaway reserve settings first.' });
    }
  });
  const admin = '/api/admin/giveaway-settings';
  app.get('/admin/giveaways', requireAdmin, (_, res) =>
    sendAdminPage(res, path.join(adminDir, 'giveaways.html')),
  );
  app.get(admin, requireAdmin, async (_, res) => {
    try {
      const list = await pool.query(
        `SELECT request_id,provider,kobo,stage,created_at,created_at<now()-interval '10 minutes' AS ready FROM cafe_ops.gift_claims_v4 WHERE stage IN ('sending','review') ORDER BY created_at LIMIT 100`,
      );
      res.json({ ...cfg(await policy(pool)), list: list.rows });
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
            `SELECT * FROM cafe_ops.gift_claims_v4 WHERE request_id=$1 AND stage IN ('sending','review') AND created_at<now()-interval '10 minutes' FOR UPDATE`,
            [b.ref],
          );
          must(j, 'Already resolved or too recent.');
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
      res
        .status(e.safe || 500)
        .json({
          message: e.safe
            ? e.message
            : 'Operation not confirmed. Refresh first.',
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
