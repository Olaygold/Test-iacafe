'use strict';
const crypto = require('crypto'),
  { one, rows, check, id, atomic, config, gate, audit, notice, wrap, login, text } = require('./core');
function secrets(mode) {
  const p = 'SUMSUB_' + mode.toUpperCase() + '_';
  return {
    token: process.env[p + 'TOKEN'],
    key: process.env[p + 'SECRET'],
    hook: process.env[p + 'WEBHOOK'],
    vault: process.env.KYC_AES_KEY,
  };
}
function ready(mode) {
  const s = secrets(mode);
  return !!(
    s.key &&
    s.token &&
    s.hook &&
    /^[a-f0-9]{64}$/i.test(s.vault) &&
    ['sandbox', 'live'].includes(mode) &&
    (mode === 'sandbox' || process.env.KYC_LIVE_AUTHORIZED === 'true')
  );
}
function encrypt(mode, ref) {
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(secrets(mode).vault, 'hex'), iv);
  return Buffer.concat([iv, cipher.update(ref, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
    'base64',
  );
}
function decrypt(mode, value) {
  if (!value) return null;
  const buf = Buffer.from(value, 'base64'),
    d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(secrets(mode).vault, 'hex'), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(-16));
  return Buffer.concat([d.update(buf.subarray(12, -16)), d.final()]).toString();
}
async function call(mode, path, data) {
  check(ready(mode), 'Provider not configured or live authorization missing.', 503);
  const s = secrets(mode),
    ts = String(Math.floor(Date.now() / 1000)),
    method = data ? 'POST' : 'GET',
    body = data ? JSON.stringify(data) : '';
  const sig = crypto
    .createHmac('sha256', s.key)
    .update(ts + method + path + body)
    .digest('hex');
  const r = await fetch('https://api.sumsub.com' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-App-Token': s.token,
      'X-App-Access-Ts': ts,
      'X-App-Access-Sig': sig,
    },
    body: body || undefined,
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  });
  check(r.ok, 'Provider connection not confirmed.', 502);
  return r.json();
}
async function levels(mode) {
  const r = await call(mode, '/resources/applicants/-/levels');
  check(Array.isArray(r.list?.items), 'No provider levels confirmed.');
  return r.list.items.map((i) => i.name).filter(Boolean);
}
function hook(pool) {
  return async (req, res) => {
    try {
      const mode = req.params.mode;
      if (!['sandbox', 'live'].includes(mode) || !secrets(mode).hook || !Buffer.isBuffer(req.body))
        return res.sendStatus(403);
      const sig = req.get('x-payload-digest') || '';
      if (
        req.get('x-payload-digest-alg') !== 'HMAC_SHA256_HEX' ||
        !/^\w{64}$/.test(sig) ||
        !/^[a-f0-9]+$/i.test(sig) ||
        !crypto.timingSafeEqual(
          Buffer.from(sig, 'hex'),
          crypto.createHmac('sha256', secrets(mode).hook).update(req.body).digest(),
        )
      )
        return res.sendStatus(401);
      const d = JSON.parse(req.body.toString());
      if (
        d.sandboxMode !== (mode === 'sandbox') ||
        !['applicantReviewed', 'applicantOnHold', 'applicantPending'].includes(d.type) ||
        !/^ia-[a-f0-9-]{36}$/.test(d.externalUserId)
      )
        return res.sendStatus(204);
      const at = Date.parse(String(d.createdAtMs).replace(' ', 'T').replace(/Z?$/, 'Z'));
      check(Number.isSafeInteger(at) && at < Date.now() + 300000);
      await atomic(pool, async (c) => {
        const a = await one(
          c,
          'select * from cafe_ops.hub_kyc where id=$1 and mode=$2 for update',
          d.externalUserId.slice(3),
          mode,
        );
        if (
          !a ||
          (await one(
            c,
            'select 1 from cafe_ops.hub_kyc where uid=$1 and mode=$2 and created>(select created from cafe_ops.hub_kyc where id=$3)',
            a.uid,
            mode,
            a.id,
          )) ||
          d.levelName !== a.level ||
          Number(a.last_event) >= at ||
          at < +a.created - 300000
        )
          return;
        const answer = d.reviewResult?.reviewAnswer;
        let state = d.type === 'applicantPending' ? 'pending' : 'review';
        if (d.type === 'applicantReviewed' && d.reviewStatus === 'completed')
          state = answer === 'GREEN' ? 'verified' : answer === 'RED' ? 'failed' : 'review';
        const retry = state === 'failed' && d.reviewResult?.reviewRejectType === 'RETRY';
        const ref = text(d.applicantId, 100);
        if (a.ref_enc && decrypt(mode, a.ref_enc) !== ref) return;
        await c.query(
          'update cafe_ops.hub_kyc set state=$1,retry=$2,ref_enc=$3,last_event=$4,updated=now() where id=$5',
          [state, retry, encrypt(mode, ref), at, a.id],
        );
        if (mode === 'live')
          await c.query(
            'insert into cafe_ops.hub_people(uid,tier) values($1,$2) on conflict(uid) do update set tier=excluded.tier',
            [a.uid, state === 'verified' ? 1 : 0],
          );
        await audit(c, 'sumsub', 'kyc', a.id, state, { mode });
        await notice(c, a.uid, 'Identity verification', `${mode}: ${state}. See Verification for details.`);
      });
      res.sendStatus(200);
    } catch {
      return res.sendStatus(503);
    }
  };
}
function mount(router, pool, io = call) {
  router.get(
    '/kyc',
    login,
    wrap(async (req) => {
      const uid = req.session.user.uid,
        x = await config(pool, uid);
      const attempts = await rows(
        pool,
        'select mode,level,state,created,updated,retry from cafe_ops.hub_kyc where uid=$1 order by created desc limit 30',
        uid,
      );
      return {
        mode: x.kycMode,
        tier: x.rank,
        attempts,
        available: x.features.includes('kyc') && ready(x.kycMode) && !!x.level,
      };
    }),
  );
  router.post(
    '/kyc',
    login,
    require('express-rate-limit')({ windowMs: 3600000, max: 5 }),
    wrap(async (req) => {
      check(req.body.consent === true, 'Consent is required.');
      const uid = req.session.user.uid;
      const a = await atomic(pool, async (c) => {
        const x = await config(c, uid, true);
        gate(x, 'kyc');
        check(ready(x.kycMode) && x.level, 'Verification not configured.', 503);
        await one(c, 'select uid from users where uid=$1 for update', uid);
        const old = await one(
          c,
          'select * from cafe_ops.hub_kyc where uid=$1 and mode=$2 order by created desc limit 1',
          uid,
          x.kycMode,
        );
        if (old?.state === 'pending') return old;
        check(!old || old.retry, 'Verification cannot be repeated.', 409);
        const t = await one(
          c,
          `insert into cafe_ops.hub_kyc(id,uid,mode,level,state,cost) values($1,$2,$3,$4,'pending',$5) returning *`,
          id(),
          uid,
          x.kycMode,
          x.level,
          x.cost,
        );
        await audit(c, String(uid), 'kyc-consent', t.id, 'Hosted verification requested', {
          mode: t.mode,
          level: t.level,
        });
        return t;
      });
      const r = await io(a.mode, '/resources/sdkIntegrations/levels/-/websdkLink', {
        levelName: a.level,
        userId: 'ia-' + a.id,
        ttlInSecs: 900,
      });
      const url = new URL(r.url);
      check(
        url.protocol === 'https:' &&
          /(^|\.)sumsub\.com$/i.test(url.hostname) &&
          !url.username &&
          !url.password,
        'Unexpected verification destination.',
      );
      return { url: url.href };
    }),
  );
}
module.exports = { ready, levels, hook, mount, decrypt };
