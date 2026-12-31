'use strict';
const crypto = require('node:crypto'),
  P = require('./provider'),
  { pool, tx, one, book, need, wrap, same, digest } = require('../rate-book');
const S = 'cafe_ops.dispatch_series',
  I = 'cafe_ops.dispatch_items',
  C = 'cafe_ops.dispatch_config',
  Q = 'cafe_ops.dispatch_checks',
  L = 'cafe_ops.dispatch_log',
  N = 'cafe_ops.dispatch_notices';
const uid = () => crypto.randomBytes(14).toString('hex'),
  conf = (c = pool, lock = '') => one(c, `SELECT * FROM ${C} WHERE singleton ${lock}`),
  log = (c, ref, event, detail = '', actor = 'worker') =>
    c.query(`INSERT INTO ${L}(ref,event,detail,actor) VALUES($1,$2,$3,$4)`, [ref, event, detail, actor]);
const cents = (n) => Math.round(Number(n) * 100),
  ref = (v) => {
    need(
      typeof v === 'string' && /^[a-zA-Z0-9_-]{8,60}$/.test(v),
      'Use an 8–60 character request_id (letters, digits, - or _).',
    );
    return v;
  };
function normalize(b) {
  const { kind, network } = b;
  need(
    ['data', 'airtime'].includes(kind) && P.nets.indexOf(network) > 0,
    'Choose airtime or Budget Data and a network.',
  );
  need(Array.isArray(b.phones) && b.phones.length > 0 && b.phones.length <= 50, 'Enter 1–50 numbers.');
  const phones = b.phones.map((x) => (typeof x === 'string' ? P.phone(x) : ''));
  need(!phones.includes(''), 'Check phone numbers. Use 080… or +234…');
  need(new Set(phones).size === phones.length, 'Duplicate numbers found. Remove them first.');
  const repeat = b.repeat ?? 'once',
    runs = Number(b.runs ?? 1);
  need(
    ['once', 'daily', 'weekly', 'monthly'].includes(repeat) &&
      Number.isInteger(runs) &&
      (repeat === 'once' ? runs === 1 : runs >= 2 && runs <= 31) &&
      runs * phones.length <= 500,
    'Choose one run or 2–31 repeats. Maximum 500 deliveries per series.',
  );
  let start = b.start || null;
  if (start) {
    need(
      typeof start === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(start),
      'Use YYYY-MM-DDTHH:mm in Lagos time.',
    );
    const t = Date.parse(start + 'Z');
    need(Number.isFinite(t) && new Date(t).toISOString().slice(0, 16) === start, 'Invalid date.');
  }
  const amount = kind === 'airtime' ? Number(b.amount) : null,
    plan = kind === 'data' ? Number(b.data_plan) : null;
  need(
    kind === 'airtime'
      ? Number.isInteger(amount) && amount >= 50 && amount <= 50000
      : Number.isSafeInteger(plan) && plan > 0,
    'Use ₦50–₦50,000 in whole naira or select a data plan.',
  );
  return { kind, network, phones, amount, plan, start, repeat, runs };
}
function times(s, now = Date.now()) {
  const t = s.start ? Date.parse(s.start + ':00+01:00') : now;
  need(
    !s.start || (t > now && t <= now + 366 * 86400000),
    'First run must be in the future, within one year.',
  );
  return Array.from({ length: s.runs }, (_, i) => {
    if (s.repeat !== 'monthly') return new Date(t + i * (s.repeat === 'weekly' ? 7 : 1) * 86400000);
    const d = new Date(t + 3600000),
      day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + i);
    d.setUTCDate(
      Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()),
    );
    return new Date(d.getTime() - 3600000);
  });
}
async function price(c, s, channel, cfg) {
  const rates = (await book(c, 'FOR SHARE')).rates;
  let provider,
    unit,
    code = null,
    name = s.network.toUpperCase() + ' airtime',
    cost = s.amount,
    validity = '';
  if (s.kind === 'data') {
    const p = await one(
      c,
      'SELECT name,provider,provider_price,user_price,api_user_price,validity,data_plan FROM public.api247_data_plans WHERE id=$1 AND network_id=$2 AND active FOR SHARE',
      [s.plan, P.nets.indexOf(s.network)],
    );
    need(p, 'Plan unavailable. Refresh plans.', 409);
    provider = p.provider;
    code = String(p.data_plan);
    name = p.name;
    cost = Number(p.provider_price);
    validity = p.validity;
    unit = cents(channel === 'api' ? p.api_user_price : p.user_price);
    need(
      Number.isSafeInteger(+code) && +code > 0 && cost > 0 && unit >= cents(cost) && /^\d+$/.test(code),
      'Plan or margin needs review.',
      409,
    );
  } else {
    const routes = require('./air').routes(channel, s.amount);
    need(routes.length, 'Normal airtime route unavailable. Check provider credentials.', 409);
    provider = routes[0].name;
    const r = channel === 'api' ? rates['api_air_' + s.network] : rates.web_airtime;
    unit =
      channel === 'web'
        ? cents(require('../../routes/airtime').purchasePrice(s.amount, r).amount_charged)
        : s.amount * 100 - Math.round(s.amount * r);
    const basis = rates[channel === 'api' ? 'cost_air_' + s.network : 'cost_airtime'];
    need(!basis || unit >= Math.ceil((s.amount * basis) / 10 - 1e-7), 'Airtime margin needs review.', 409);
  }
  need(s.kind === 'airtime' || P.ready(provider), 'Provider is not configured for this service.', 409);
  need(
    Number.isSafeInteger(unit) && unit > 0 && unit * s.phones.length <= 100000000,
    'Run exceeds ₦1 million or has invalid pricing.',
  );
  return { provider, unit, name, code, cost, validity };
}
const tag = (s, p) =>
  digest([s, ...['provider', 'unit', 'name', 'code', 'cost', 'validity'].map((k) => p[k])]);
const compact = (p) => ({ product: p.name, unit_price: p.unit / 100, validity: p.validity });
async function submit(u, b, commit, mode) {
  const s = normalize(b),
    request = ref(b.request_id),
    signature = digest(s);
  const feature = s.start || s.repeat !== 'once' ? 'schedule' : 'bulk';
  need(
    !mode || feature === mode,
    mode === 'bulk'
      ? 'Use Scheduler for future or repeating deliveries.'
      : 'Choose a future date and time.',
  );
  if (mode === 'schedule') need(s.start, 'Choose a future date and time.');
  return tx(async (c) => {
    const user = await one(c, 'SELECT pin,is_locked FROM users WHERE uid=$1 FOR UPDATE', [u.uid]);
    need(user && !user.is_locked && (!u.hash || user.pin === u.hash), 'Account unavailable.', 403);
    const prior = await one(
      c,
      `SELECT id,signature FROM ${S} WHERE uid=$1 AND channel=$2 AND request_id=$3`,
      [u.uid, u.channel, request],
    );
    if (prior) {
      need(commit && prior.signature === signature, 'This request ID is already in use.', 409);
      return { id: prior.id, duplicate: true, request_id: request };
    }
    const cfg = await conf(c, 'FOR SHARE');
    need(
      cfg.verify && (feature === 'bulk' ? cfg.enabled : cfg.scheduler),
      feature === 'bulk' ? 'Bulk purchases are paused.' : 'Scheduler is paused.',
      503,
    );
    const dates = times(s),
      p = await price(c, s, u.channel, cfg),
      total = p.unit * s.phones.length,
      token = digest([u.uid, u.channel, request, tag(s, p)]);
    if (!commit)
      return {
        ...compact(p),
        quote: token,
        per_run: total / 100,
        total: (total * s.runs) / 100,
        recipients: s.phones.length,
        runs: s.runs,
        first: dates[0],
        last: dates.at(-1),
      };
    need(b.quote === token, 'Price, schedule or recipients changed. Review again.', 409);
    const lim = await one(
      c,
      `SELECT count(*)::int n FROM ${I} i JOIN ${S} s ON i.series=s.id WHERE s.uid=$1 AND (i.state='scheduled' OR s.created>now()-interval '24 hours')`,
      [u.uid],
    );
    need(lim.n + s.phones.length * s.runs <= 1500, 'Too many scheduled deliveries on this account.', 429);
    const id = 'batch_' + uid();
    await c.query(
      `INSERT INTO ${S}(id,uid,channel,key_id,request_id,signature,spec,price) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, u.uid, u.channel, u.key || null, request, signature, s, p],
    );
    const items = dates.flatMap((due, i) =>
      s.phones.map((phone) => ({ due, run: i + 1, phone, ref: 'iaB' + uid() })),
    );
    await c.query(
      `INSERT INTO ${I}(series,ref,run,phone,due) SELECT $1,x.ref,x.run,x.phone,x.due FROM jsonb_to_recordset($2::jsonb) x(ref text,run int,phone text,due timestamptz)`,
      [id, JSON.stringify(items)],
    );
    await log(c, id, 'scheduled', String(items.length), u.channel);
    return { id, request_id: request, deliveries: items.length };
  });
}
async function notice(c, j, state, reason) {
  const charged = ['skipped', 'refunded', 'cancelled'].includes(state) ? 0 : j.price.unit / 100;
  const data = {
    batch_id: j.series,
    feature: j.feature,
    request_id: j.request_id,
    item_id: j.ref,
    run: j.run,
    status: state,
    amount_charged: charged,
    reason,
  };
  await c.query(
    `INSERT INTO ${N}(uid,channel,ref,state,body,payload) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [
      j.uid,
      j.channel,
      j.ref,
      state,
      `${j.price.name} • …${j.phone.slice(-4)} • ${state}. ${reason.replaceAll('_', ' ')}. Run ${j.run}.`,
      data,
    ],
  );
}
const joined = `SELECT i.*,s.uid,s.channel,s.key_id,s.request_id,s.price,s.spec,s.cancelled,s.feature FROM ${I} i JOIN ${S} s ON s.id=i.series`;
async function take() {
  return tx(async (c) => {
    const cfg = await conf(c, 'FOR SHARE');
    if (!cfg?.verify || !(cfg.enabled || cfg.scheduler)) return;
    const j = await one(
      c,
      `${joined} WHERE i.state='scheduled' AND i.due<=now() AND CASE WHEN s.feature='bulk' THEN $1::boolean ELSE $2::boolean END ORDER BY i.due,i.ref LIMIT 1 FOR UPDATE OF i SKIP LOCKED`,
      [cfg.enabled, cfg.scheduler],
    );
    if (!j) return;
    const skip = async (reason) => {
      await c.query(`UPDATE ${I} SET state='skipped',reason=$2,updated=now() WHERE ref=$1`, [
        j.ref,
        reason,
      ]);
      await notice(c, j, 'skipped', reason);
      await log(c, j.ref, 'skipped', reason);
      return { skip: true };
    };
    if (j.cancelled || Date.now() - j.due.getTime() > 900000) return skip('missed_window');
    const u = await one(c, 'SELECT balance,is_locked FROM users WHERE uid=$1 FOR UPDATE', [j.uid]);
    if (!u || u.is_locked) return skip('account_unavailable');
    if (j.channel === 'api') {
      const key = await one(
        c,
        'SELECT scopes FROM user_api_keys WHERE id::text=$1 AND uid=$2 AND active FOR SHARE',
        [j.key_id, j.uid],
      );
      if (!Array.isArray(key?.scopes) || !key.scopes.includes('batches')) return skip('key_revoked');
    }
    const s = j.spec;
    let p;
    try {
      p = await price(c, s, j.channel, cfg);
    } catch (e) {
      if (e.safe) return skip('offer_unavailable');
      throw e;
    }
    if (tag(s, p) !== tag(s, j.price)) return skip('price_or_plan_changed');
    const before = cents(u.balance);
    if (!Number.isSafeInteger(before) || before < p.unit) return skip('insufficient_balance');
    const after = (before - p.unit) / 100,
      charged = p.unit / 100,
      face = s.amount || charged;
    const row = await one(
      c,
      `INSERT INTO transactions(request_id,transaction_ref,uid,type,status,amount,amount_charged,discount,balance_before,balance_after,phone,customer_id,product,service_id,provider,message,created_at,updated_at) VALUES($1::text,$1::text,$2,$3,'processing',$4,$5,$6,$7,$8,$9::text,$9::text,$10,$11,$12,CASE WHEN $13::boolean THEN 'Scheduled delivery' ELSE 'Bulk purchase' END,now(),now()) RETURNING id`,
      [
        j.ref,
        j.uid,
        'bulk_' + s.kind,
        face,
        charged,
        +(face - charged).toFixed(2),
        before / 100,
        after,
        j.phone,
        p.name,
        p.code || s.network,
        p.provider,
        j.feature === 'schedule',
      ],
    );
    await c.query('UPDATE users SET balance=$1 WHERE uid=$2', [after, j.uid]);
    await c.query(`UPDATE ${I} SET ledger_id=$2,state='sending',started=now(),updated=now() WHERE ref=$1`, [
      j.ref,
      row.id,
    ]);
    const upstream = 'ord' + uid();
    const check = await one(
      c,
      `INSERT INTO ${Q}(origin,source_id,uid,ref,provider,kind,phone,network,amount,product,state,due) VALUES('batch',$1,$2,$3,$4,$5,$6,$7,$8,$9,'sending',now()+interval '2 minutes') RETURNING *`,
      [
        j.ref,
        j.uid,
        upstream,
        s.kind === 'airtime' ? require('./air').account(j.channel, p.provider) : p.provider,
        s.kind,
        j.phone,
        s.network,
        p.cost,
        p.name,
      ],
    );
    await log(c, j.ref, 'sending', p.provider);
    await notice(c, j, 'sending', 'payment_recorded');
    return { ...check, code: p.code, face: s.amount, channel: j.channel, ledger: row.id };
  });
}
module.exports = {
  P,
  pool,
  tx,
  one,
  need,
  wrap,
  same,
  ref,
  C,
  S,
  I,
  Q,
  L,
  N,
  uid,
  conf,
  joined,
  submit,
  take,
  notice,
  log,
  times,
};
