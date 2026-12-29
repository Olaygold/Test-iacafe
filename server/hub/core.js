'use strict';
const { randomUUID, createHash } = require('crypto'),
  { atomic } = require('../../lib/settle');
const features = [
  'bulk-airtime',
  'bulk-data',
  'scheduled-airtime',
  'scheduled-data',
  'apple',
  'google',
  'phone',
  'community',
  'notices',
  'mail',
  'push',
  'sms',
];
const languages = ['en', 'ha', 'yo', 'ig', 'fr', 'ar', 'es', 'pt', 'zh'];
const rows = async (c, q, ...a) => (await c.query(q, a)).rows,
  one = async (...a) => (await rows(...a))[0];
function check(ok, msg = 'Check the supplied details.', status = 400) {
  if (!ok) throw Object.assign(Error(msg), { safe: status });
}
function number(v, min = 0, max = 100000000) {
  check(Number.isSafeInteger(v) && v >= min && v <= max);
  return v;
}
function text(s, max = 140, min = 1) {
  check(
    typeof s === 'string' && s.trim().length >= min && s.length <= max && !/[\x00-\x08\x0b-\x1f]/.test(s),
  );
  return s.trim();
}
const uuid = (s) => {
  check(typeof s === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s));
  return s;
};
function phone(v) {
  const n = String(v || '')
    .replace(/[ ()-]/g, '')
    .replace(/^\+?234/, '0');
  check(/^0[789][01]\d{8}$/.test(n), 'Use a Nigerian mobile number.');
  return n;
}
const digest = (s) => createHash('sha256').update(s).digest('hex');
const audit = (c, actor, op, id, reason, details = {}) =>
  c.query('insert into cafe_ops.audit(actor,action,subject,reason,current_value) values($1,$2,$3,$4,$5)', [
    actor,
    'hub.' + op,
    id,
    reason,
    details,
  ]);
async function config(c, uid, lock = false) {
  const { config: x, revision } = await one(
    c,
    'select config,revision from cafe_ops.hub_control where singleton' + (lock ? ' for share' : ''),
  );
  const u =
    uid && (await one(c, 'select * from cafe_ops.hub_people where uid=$1' + (lock ? ' for share' : ''), uid));
  const group =
    uid &&
    (await one(
      c,
      'select blocked from cafe_ops.hub_groups where name=$1' + (lock ? ' for share' : ''),
      u?.group_name || 'standard',
    ));
  return {
    ...x,
    revision,
    lang: u?.lang,
    channels: u?.channels || [],
    rank: u?.tier || 0,
    features: x.features.filter((f) => features.includes(f) && !u?.blocked.includes(f) && !group?.blocked.includes(f)),
  };
}
function gate(x, f) {
  check(x.features.includes(f), 'This feature is currently unavailable.', 403);
}
const wrap = (fn) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const data = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, ...data });
  } catch (e) {
    if (!e.safe) console.warn('Hub', req.route?.path, e.code || e.name);
    if (!res.headersSent)
      res
        .status(e.safe || 503)
        .json({
          success: false,
          message: e.safe ? e.message : 'Service unavailable. Check status before trying again.',
        });
  }
};
const notice = (c, uid, title, body) =>
  c.query("insert into notifications(uid,title,body,type) values($1,$2,$3,'info')", [uid, title, body]);
const web = (req, res, next) => {
  if (
    req.method !== 'GET' &&
    (!req.is('application/json') || req.get('x-ia-hub') !== '1' || req.get('sec-fetch-site') === 'cross-site')
  )
    return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  next();
};
const login = (req, res, next) =>
  req.session?.user?.uid ? next() : res.status(401).json({ message: 'Sign in first.' });
module.exports = {
  features,
  languages,
  rows,
  one,
  check,
  number,
  text,
  uuid,
  phone,
  digest,
  audit,
  config,
  gate,
  wrap,
  notice,
  web,
  login,
  id: randomUUID,
  atomic,
};
