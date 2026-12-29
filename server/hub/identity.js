'use strict';
const { one, check, text, phone, digest, config, gate, wrap, atomic, audit, login } = require('./core'),
  jose = require('jose'),
  bcrypt = require('bcrypt'),
  crypto = require('crypto');
const random = () => crypto.randomBytes(32).toString('base64url');
const google = {
    issuer: 'https://accounts.google.com',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
  },
  apple = {
    issuer: 'https://appleid.apple.com',
    auth: 'https://appleid.apple.com/auth/authorize',
    token: 'https://appleid.apple.com/auth/token',
    jwks: 'https://appleid.apple.com/auth/keys',
  };
const registry = new Map([
  ['apple', apple],
  ['google', google],
]);
const keys = new Map();
const E = process.env;
function ready() {
  return {
    phone: !!(E.TWILIO_ACCOUNT_SID && E.TWILIO_AUTH_TOKEN && E.TWILIO_VERIFY_SERVICE_SID),
    google: !!(E.GOOGLE_CLIENT_ID && E.GOOGLE_CLIENT_SECRET && E.PUBLIC_ORIGIN),
    apple: !!(
      E.APPLE_SERVICES_ID &&
      E.APPLE_TEAM_ID &&
      E.APPLE_KEY_ID &&
      E.APPLE_PRIVATE_KEY &&
      E.PUBLIC_ORIGIN
    ),
  };
}
const subject = (p, s) => digest(p + ':' + s),
  bound = (req) => digest(req.sessionID);
const url = (p) => E.PUBLIC_ORIGIN + '/api/hub/auth/' + p + '/callback';
async function post(url, data, auth) {
  const r = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(auth ? { Authorization: auth } : {}),
    },
    body: new URLSearchParams(data),
  });
  check(r.ok, 'Could not verify. Try again later.', 400);
  return r.json();
}
async function sms(n, code) {
  const token = Buffer.from(E.TWILIO_ACCOUNT_SID + ':' + E.TWILIO_AUTH_TOKEN).toString('base64');
  const To = '+234' + n.slice(1);
  const r = await post(
    'https://verify.twilio.com/v2/Services/' +
      encodeURIComponent(E.TWILIO_VERIFY_SERVICE_SID) +
      (code ? '/VerificationCheck' : '/Verifications'),
    { To, ...(code ? { Code: code } : { Channel: 'sms' }) },
    'Basic ' + token,
  );
  check(r.to === To && r.status === (code ? 'approved' : 'pending'), 'Verification not approved.');
  return true;
}
async function claims(token, p, nonce, remote) {
  const spec = registry.get(p);
  check(spec);
  if (!keys.has(p)) keys.set(p, jose.createRemoteJWKSet(new URL(spec.jwks), { timeoutDuration: 6000 }));
  const aud = p === 'apple' ? E.APPLE_SERVICES_ID : E.GOOGLE_CLIENT_ID;
  const { payload: v } = await jose.jwtVerify(token, remote || keys.get(p), {
    issuer: p === 'google' ? [spec.issuer, 'accounts.google.com'] : spec.issuer,
    audience: aud,
    algorithms: ['RS256'],
    requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
    maxTokenAge: '10m',
  });
  check(
    v.nonce === nonce &&
      v.sub &&
      (!v.azp || v.azp === aud) &&
      (!Array.isArray(v.aud) || v.aud.length === 1 || v.azp === aud),
    'Identity mismatch.',
  );
  return {
    sub: v.sub,
    email:
      [true, 'true'].includes(v.email_verified) && typeof v.email === 'string' ? v.email.toLowerCase() : null,
  };
}
async function exchange(p, code, nonce, verifier) {
  const spec = registry.get(p);
  const apple = p === 'apple';
  const client_id = apple ? E.APPLE_SERVICES_ID : E.GOOGLE_CLIENT_ID;
  const secret = apple
    ? await new jose.SignJWT({})
        .setIssuer(E.APPLE_TEAM_ID)
        .setSubject(client_id)
        .setAudience(spec.issuer)
        .setIssuedAt()
        .setExpirationTime('5m')
        .setProtectedHeader({ alg: 'ES256', kid: E.APPLE_KEY_ID })
        .sign(await jose.importPKCS8(E.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'), 'ES256'))
    : E.GOOGLE_CLIENT_SECRET;
  const r = await post(spec.token, {
    client_id,
    client_secret: secret,
    code,
    redirect_uri: url(p),
    grant_type: 'authorization_code',
    ...(!apple ? { code_verifier: verifier } : {}),
  });
  return claims(r.id_token, p, nonce);
}
async function password(c, uid, pw) {
  const u = await one(c, 'select password,phone from users where uid=$1 and is_locked is not true', uid);
  check(
    u && typeof pw === 'string' && (await bcrypt.compare(pw, u.password)),
    'Confirm your account password.',
    403,
  );
  return u;
}
async function linked(c, uid, p, sub) {
  await c.query('insert into cafe_ops.hub_identities(provider,subject,uid) values($1,$2,$3)', [p, sub, uid]);
  await audit(c, String(uid), 'link', p, 'Verified login method linked');
}
async function completeRegistration(c, req, user) {
  const v = req.session.hubVerified;
  if (!v) return;
  check(v.until > Date.now(), 'Verification expired.');
  gate(await config(c, user.uid, true), v.provider);
  check(v.provider !== 'phone' || v.subject === subject('phone', user.phone), 'Use verified number.');
  check(!v.email || v.email === user.email.toLowerCase(), 'Use verified email.');
  await linked(c, user.uid, v.provider, v.subject);
}
async function resolve(pool, req, p, proof, challenge) {
  const sub = subject(p, proof.sub);
  const uid = req.session.user?.uid;
  const result = await atomic(pool, async (c) => {
    const match = await one(
      c,
      'select uid from cafe_ops.hub_identities where provider=$1 and subject=$2',
      p,
      sub,
    );
    gate(await config(c, match?.uid || uid, true), p);
    if (challenge.purpose === 'link') {
      check(uid && String(uid) === String(challenge.uid) && !match, 'Cannot link this identity.', 409);
      if (p === 'phone')
        check((await one(c, 'select phone from users where uid=$1 for share', uid)).phone === proof.sub);
      await linked(c, uid, p, sub);
      return { redirect: '/access' };
    }
    check(!uid, 'Sign out before switching accounts.');
    if (!match) {
      check(
        challenge.purpose === 'register',
        'Sign in with your existing method and link this identity in Account access.',
        403,
      );
      if (proof.email || p === 'phone')
        check(
          !(await one(
            c,
            'select uid from users where lower(email)=$1 or phone=$2',
            proof.email || null,
            p === 'phone' ? proof.sub : null,
          )),
          'Use your existing login and link in Account access.',
          409,
        );
      return { pending: true };
    }
    const u = await one(
      c,
      `update users set last_active_at=now() where uid=$1 and is_locked is not true returning uid,full_name,email,phone,balance,auth_revision`,
      match.uid,
    );
    check(u && (p !== 'phone' || u.phone === proof.sub), 'Sign-in unavailable.', 403);
    await audit(c, String(u.uid), 'signin', p, 'Verified login');
    return { u };
  });
  if (result.pending) {
    req.session.hubVerified = {
      provider: p,
      subject: sub,
      email: proof.email,
      until: Date.now() + 600000,
      phone: p === 'phone' ? proof.sub : null,
    };
    return { redirect: '/register' };
  }
  if (result.u) {
    const u = result.u;
    await new Promise((ok, no) => req.session.regenerate((e) => (e ? no(e) : ok())));
    req.session.user = {
      uid: u.uid,
      revision: u.auth_revision,
      fullName: u.full_name,
      email: u.email,
      phone: u.phone,
      balance: u.balance,
    };
    await new Promise((ok, no) => req.session.save((e) => (e ? no(e) : ok())));
    return { redirect: '/dashboard' };
  }
  return result;
}
function mount(router, pool, transport = { sms, exchange }) {
  const limit = require('express-rate-limit')({ windowMs: 900000, max: 12 });
  router.post(
    '/auth/start',
    limit,
    wrap(async (req) => {
      const { provider: p, purpose } = req.body,
        uid = req.session.user?.uid;
      check(
        ['login', 'link', 'register', 'recover'].includes(purpose) &&
          ['apple', 'google', 'phone'].includes(p),
      );
      gate(await config(pool, uid), p);
      check(ready()[p], 'Provider not configured.', 503);
      check((purpose === 'link') === !!uid, 'Choose the appropriate sign-in action.');
      const n = p === 'phone' ? phone(req.body.phone) : null;
      if (uid) {
        const u = await password(pool, uid, req.body.password);
        check(!n || n === u.phone, 'Verify the phone number on your account.');
      }
      const state = random(),
        nonce = random();
      req.session.hubAuth = { state: digest(state), verifier: random() };
      delete req.session.hubVerified;
      await atomic(pool, async (c) => {
        if (n) {
          await c.query('select pg_advisory_xact_lock(hashtextextended($1,1))', [n]);
          const count = await one(
            c,
            "select count(*)::int n,max(created)>now()-interval '60 seconds' recent from cafe_ops.hub_challenges where subject=$1 and created>now()-interval '1 hour'",
            subject(p, n),
          );
          check(count.n < 5 && !count.recent, 'Wait before requesting another code.', 429);
        }
        await c.query(
          `insert into cafe_ops.hub_challenges(id,provider,binding,purpose,subject,uid,nonce,expires) values($1,$2,$3,$4,$5,$6,$7,now()+interval '5 minutes')`,
          [digest(state), p, bound(req), purpose, n ? subject(p, n) : null, uid || null, nonce],
        );
      });
      if (n) {
        await transport.sms(n);
        return { challenge: state };
      }
      const args = {
        client_id: p === 'google' ? E.GOOGLE_CLIENT_ID : E.APPLE_SERVICES_ID,
        response_type: 'code',
        redirect_uri: url(p),
        state,
        nonce,
        ...(p === 'google'
          ? {
              scope: 'openid email',
              code_challenge: crypto
                .createHash('sha256')
                .update(req.session.hubAuth.verifier)
                .digest('base64url'),
              code_challenge_method: 'S256',
            }
          : { response_mode: 'query' }),
      };
      return { redirect: registry.get(p).auth + '?' + new URLSearchParams(args) };
    }),
  );
  router.post(
    '/auth/verify',
    limit,
    wrap(async (req) => {
      const n = phone(req.body.phone),
        k = digest(text(req.body.challenge));
      check(req.session.hubAuth?.state === k && /^\d{4,10}$/.test(req.body.code), 'Check the code.');
      const v = await one(
        pool,
        `update cafe_ops.hub_challenges set tries=tries+1 where id=$1 and binding=$2 and provider='phone' and subject=$3 and tries<5 and expires>now() returning *`,
        k,
        bound(req),
        subject('phone', n),
      );
      check(v, 'Code expired.');
      check(await transport.sms(n, String(req.body.code)));
      check(
        (
          await pool.query('update cafe_ops.hub_challenges set expires=now() where id=$1 and expires>now()', [
            k,
          ])
        ).rowCount === 1,
        'Code expired.',
      );
      delete req.session.hubAuth;
      return resolve(pool, req, 'phone', { sub: n }, v);
    }),
  );
  router.get('/auth/:provider/callback', async (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    try {
      const p = req.params.provider,
        k = digest(text(req.query.state)),
        s = req.session.hubAuth;
      check(registry.has(p) && s?.state === k);
      const v = await one(
        pool,
        'delete from cafe_ops.hub_challenges where id=$1 and provider=$2 and binding=$3 and expires>now() returning *',
        k,
        p,
        bound(req),
      );
      check(v);
      delete req.session.hubAuth;
      const proof = await transport.exchange(p, text(req.query.code, 3000), v.nonce, s.verifier);
      const o = await resolve(pool, req, p, proof, v);
      res.redirect(o.redirect);
    } catch {
      res.redirect(
        req.session.user
          ? '/access?failed=1'
          : '/login?error=Sign-in%20not%20confirmed.%20Use%20your%20existing%20login%20to%20link.',
      );
    }
  });
  router.post(
    '/auth/disconnect',
    login,
    limit,
    wrap((req) =>
      atomic(pool, async (c) => {
        const uid = req.session.user.uid,
          p = text(req.body.provider);
        await password(c, uid, req.body.password);
        check(
          (await c.query('delete from cafe_ops.hub_identities where uid=$1 and provider=$2', [uid, p]))
            .rowCount === 1,
        );
        const u = await one(
          c,
          'update users set auth_revision=auth_revision+1 where uid=$1 returning auth_revision',
          uid,
        );
        req.session.user.revision = u.auth_revision;
        await audit(c, String(uid), 'unlink', p, 'Password confirmed');
        return {};
      }),
    ),
  );
}
module.exports = { mount, completeRegistration, claims, ready, subject };
