'use strict';
const { pool } = require('../db'),
  crypto = require('node:crypto');
const B = 'cafe_ops.price_book_v1',
  A = 'cafe_ops.price_audit_v1',
  O = 'cafe_ops.exam_orders_v1';
const need = (v, msg, status = 400) => {
  if (!v) throw Object.assign(Error(msg), { safe: status });
};
const one = async (c, sql, params) => (await c.query(sql, params)).rows[0];
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout='5s'");
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
const n = (name, fallback) => Number(process.env[name] ?? fallback),
  modern = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').trim().toLowerCase() === 'amaksub';
const defs = [];
function rule(k, label, web, api, kind = 'Discount %', max = 20) {
  defs.push({ k, label, web, api, kind, max });
}
rule('ticket', 'Tickets · organiser fee', 2, null, 'Fee %');
rule('smm', 'Social boost · next sync', 10, 8, 'Markup %', 500);
rule('bell', 'Deposit fallback · Bell', 40, null, 'Flat ₦', 500);
for (const [k, d] of [
  ['paga', 0.9],
  ['nomba', 1.1],
])
  rule(
    k,
    'Deposit fallback · ' + k,
    +(d + n('PLUZZPAY_FEE_BUMP', 0.001) * 100).toFixed(2),
    null,
    'Fee %',
    10,
  );
rule('airtime', 'Airtime · all networks', modern ? 2.5 : 2, null);
for (const [id, title, d, l] of [
  ['mtn', 'MTN', 3, 2.2],
  ['airtel', 'Airtel', 2.5, 2.5],
  ['glo', 'Glo', 4, 2.5],
  ['9mobile', '9mobile', 3.5, 2.5],
])
  rule('air_' + id, 'Airtime · ' + title, null, modern ? d : l);
rule('power', 'Electricity', 0.5, 0.7);
rule('jos', 'Electricity · Jos override', null, 0.6);
for (const name of ['dstv', 'gotv', 'startimes', 'showmax'])
  rule(name, 'Cable · ' + name.toUpperCase(), name === 'startimes' ? 1 : 0.6, name === 'startimes' ? 1 : 0.8);
rule('recharge', 'Recharge PINs', Number(process.env.EPINS_DISCOUNT_PCT) || 2, n('EPINS_DISCOUNT_PCT', 2.5));
rule('standard', 'Standard data', null, 0);
rule('bet', 'Betting', null, 0);
rule('transfer', 'Wallet transfer', n('TRANSFER_FEE_PERCENT', 0), null, 'Fee %');
rule('withdraw', 'Withdrawal · above cutoff', 5, null, 'Fee %');
rule('small', 'Withdrawal · up to cutoff', 55, null, 'Flat ₦', 5000);
rule('cutoff', 'Withdrawal cutoff', 1000, null, 'Threshold ₦', 1000000);
rule(
  'convert',
  'Airtime to cash',
  n('A2C_CHARGE_PERCENT_USER', 10),
  n('A2C_CHARGE_PERCENT_API', 8),
  'Fee %',
  80,
);
rule('flat', 'Conversion · below cutoff', n('A2C_FLAT_FEE', 50), n('A2C_FLAT_FEE', 0), 'Flat ₦', 5000);
rule(
  'limit',
  'Conversion cutoff',
  n('A2C_FLAT_FEE_THRESHOLD', 500),
  n('A2C_FLAT_FEE_THRESHOLD', 500),
  'Threshold ₦',
  1000000,
);
function rateSet(obj) {
  let out = {};
  for (const item of defs)
    for (const side of ['web', 'api'])
      if (item[side] !== null) {
        const k = side + '_' + item.k,
          v = obj[k] ?? item[side];
        need(
          /^\d+(\.\d{1,2})?$/.test(String(v)) && Number(v) <= item.max,
          `${item.label} (${side}): enter 0–${item.max} with up to two decimals.`,
        );
        out[k] = Number(v);
      }
  for (const d of defs) {
    const k = 'cost_' + d.k;
    if (d.kind === 'Discount %' && obj[k] != null) {
      const v = obj[k];
      need(/^\d{1,5}(\.\d{1,2})?$/.test(String(v)) && +v > 0, 'Cost must be a positive amount per ₦1,000.');
      out[k] = Number(v);
    }
  }
  return out;
}
const book = async (c = pool, lock = '') => {
  const s = await one(c, `SELECT * FROM ${B} WHERE singleton ${lock}`);
  need(s, 'Price book unavailable. Check installation.', 503);
  s.rates = rateSet(s.rates);
  return s;
};
const load = async (req, res, next) => {
  try {
    req.rates = rateSet((await one(pool, `SELECT rates FROM ${B} WHERE singleton`)).rates);
    if (req.method === 'POST' && req.body?.quoted && !req.originalUrl.startsWith('/devapi/')) {
      const msg = 'Price changed. Refresh and confirm the new amount.';
      if (
        Object.entries(req.body.quoted).some(
          ([k, v]) => !k.startsWith('web_') || v == null || Number(v) !== req.rates[k],
        )
      )
        return res.status(409).json({ success: false, msg, message: msg });
    }
    next();
  } catch {
    res.status(503).json({ success: false, msg: 'Current rates unavailable. Please reload.' });
  }
};
const digest = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const wrap = (fn) => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, ...result });
  } catch (e) {
    if (!e.safe) console.warn('[Commerce]', req.method, req.route?.path || 'route',require('./sql-diagnostic')(e));
    const msg = e.safe ? e.message : 'Cannot confirm this operation. Check order history before retrying.';
    res.status(e.safe || 503).json({ success: false, msg, error: { message: msg } });
  }
};
function same(req) {
  let ok = false;
  try {
    ok =
      (!req.get('origin') || new URL(req.get('origin')).host === req.get('host')) &&
      req.get('sec-fetch-site') !== 'cross-site' &&
      req.is('application/json');
  } catch {}
  need(ok, 'Reload this page first.', 403);
}
module.exports = { B, A, O, need, pool, one, tx, book, load, rateSet, defs, wrap, same, digest };
