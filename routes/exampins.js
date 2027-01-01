'use strict';
const express = require('express'),
  bcrypt = require('bcrypt'),
  crypto = require('node:crypto'),
  limit = require('express-rate-limit'),
  web = express.Router(),
  api = express.Router();
const { pool, tx, one, book, need, wrap, same, O } = require('../server/rate-book');
const provider = require('../server/exam-provider');
const guard = limit({
  windowMs: 60000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, msg: 'Too many requests. Wait a minute.' },
});
const pinKey = () => Buffer.from(process.env.EPINS_KEY || '', 'hex');
function seal(pin) {
  const iv = crypto.randomBytes(12),
    c = crypto.createCipheriv('aes-256-gcm', pinKey(), iv),
    data = Buffer.concat([c.update(pin, 'utf8'), c.final()]);
  return [data, iv, c.getAuthTag()];
}
function open(x) {
  if (!x.pin_iv && !x.pin_tag) return Buffer.from(x.pin_cipher).toString('utf8');
  const d = crypto.createDecipheriv('aes-256-gcm', pinKey(), x.pin_iv);
  d.setAuthTag(x.pin_tag);
  return Buffer.concat([d.update(x.pin_cipher), d.final()]).toString('utf8');
}
const code = (v) => {
  need(
    typeof v === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(v),
    'request_id must contain 8–64 letters, digits, - or _.',
  );
  return v;
};
function context(req) {
  const developer = !!req.api;
  const uid = developer ? req.api.uid : req.session?.user?.uid;
  need(uid, 'Sign in first.', 401);
  if (developer)
    need(
      Array.isArray(req.api.scopes) && req.api.scopes.includes('exampins'),
      'Create a key with the exampins scope in Profile.',
      403,
    );
  else if (req.method === 'POST') same(req);
  return { uid: String(uid), channel: developer ? 'api' : 'web' };
}
async function verify(uid, pin) {
  const u = await one(pool, 'SELECT pin,is_locked FROM public.users WHERE uid=$1', [uid]);
  need(
    u && !u.is_locked && u.pin && /^\d{4}$/.test(String(pin)) && (await bcrypt.compare(String(pin), u.pin)),
    'Check your wallet PIN or account status.',
    403,
  );
  return u.pin;
}
const find = (c, u, key) =>
  one(c, `SELECT * FROM ${O} WHERE uid=$1 AND channel=$2 AND client_ref=$3`, [u.uid, u.channel, key]);
async function cards(uid, ref) {
  return (
    await pool.query(
      `SELECT service_name,serial,pin_cipher,pin_iv,pin_tag,instruction FROM public.epin_vouchers WHERE uid=$1 AND request_id=$2 AND service_type='exampin' ORDER BY id`,
      [uid, ref],
    )
  ).rows.map((x) => ({
    card_name: x.service_name,
    serial_no: x.serial,
    pin: open(x),
    instruction: x.instruction,
  }));
}
async function send(res, o) {
  const success = o.state === 'success',
    failed = o.state === 'refunded';
  const data = {
    success,
    status: o.state,
    request_id: o.channel === 'web' ? o.ref : o.client_ref,
    reference: o.ref,
    card_type_id: o.card_id,
    card_name: o.product,
    quantity: o.qty,
    unit_price: Number(o.unit),
    total_charged: failed ? 0 : Number((o.unit * o.qty).toFixed(2)),
    stored: success ? o.qty : 0,
    msg: success
      ? 'PINs issued.'
      : failed
        ? 'Provider declined. Wallet refunded.'
        : 'Checking delivery. Do not pay again. Contact support with the reference.',
  };
  if (success && o.channel === 'api') {
    data.cards = await cards(o.uid, o.ref);
    need(data.cards.length === o.qty, 'Contact support to retrieve your order. Do not pay again.', 503);
  }
  res.status(success ? 200 : failed ? 422 : 202).json(data);
}
api.use(wrapAccount);
async function wrapAccount(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  try {
    const user = await one(pool, 'SELECT is_locked FROM public.users WHERE uid=$1', [req.api.uid]);
    if (!user || user.is_locked) return res.status(403).json({ success: false, msg: 'Account unavailable.' });
    next();
  } catch {
    return res.status(503).json({ success: false, msg: 'Account check unavailable.' });
  }
}
const products = wrap(async (req) => {
  const { channel } = context(req),
    s = await book(),
    config = provider.configured();
  return {
    products:
      !config.provider || !config.vault
        ? []
        : s.exam
            .filter((x) => provider.available(s, x))
            .map((x) => ({
              card_type_id: x.id,
              card_name: x.name,
              price: x[channel],
              availability: 'In stock',
              in_stock: true,
            })),
    currency: 'NGN',
  };
});
async function reserve(u, input) {
  const id = String(input.card_type_id ?? '').trim(),
    qty = Number(input.quantity),
    key = code(input.request_id),
    expected = provider.cents(input.unit_price);
  need(
    id &&
      Number.isInteger(qty) &&
      qty >= 1 &&
      qty <= 100 &&
      ['string', 'number'].includes(typeof input.quantity) &&
      expected,
    'Select an exam product, quantity (1–100) and quoted unit_price.',
  );
  const hash = u.channel === 'web' ? await verify(u.uid, input.pin) : null;
  return tx(async (c) => {
    const user = await one(c, 'SELECT balance,pin,is_locked FROM public.users WHERE uid=$1 FOR UPDATE', [
      u.uid,
    ]);
    need(user && !user.is_locked && (!hash || hash === user.pin), 'Account unavailable.', 403);
    const prior = await find(c, u, key);
    if (prior) {
      need(
        prior.card_id === id && prior.qty === qty && Math.round(prior.unit * 100) === expected,
        'Reference already used for a different order.',
        409,
      );
      return { order: prior };
    }
    const cfg = provider.configured();
    need(cfg.provider && cfg.vault, 'Exam PIN sales are not configured.', 409);
    const s = await book(c, 'FOR SHARE'),
      p = s.exam.find((v) => v.id === id);
    need(
      p && provider.available(s, p) && Math.round(p[u.channel] * 100) === expected,
      'Price or stock changed. Refresh products before paying.',
      409,
    );
    const before = Math.round(Number(user.balance) * 100),
      total = expected * qty;
    need(Number.isSafeInteger(before) && before >= total, 'Insufficient wallet balance.', 402);
    const ref = 'exam_' + crypto.randomUUID();
    const order = await one(
      c,
      `INSERT INTO ${O}(ref,uid,channel,client_ref,card_id,product,qty,cost,unit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [ref, u.uid, u.channel, key, id, p.name, qty, p.cost, p[u.channel]],
    );
    await c.query('UPDATE public.users SET balance=balance-$1 WHERE uid=$2', [total / 100, u.uid]);
    await c.query(
      `INSERT INTO public.transactions(request_id,uid,provider,type,status,amount,amount_charged,discount,balance_before,balance_after,product,service_id,reference,message,units,created_at) VALUES($1::text,$2,'naijaresultpins','exampin','processing',$3::numeric,($3::numeric)::text,0,$4,$5,$6,$7,$1::text,'Awaiting exam card delivery',$8,now())`,
      [ref, u.uid, total / 100, before / 100, (before - total) / 100, p.name, id, qty],
    );
    return { order, newOrder: true };
  });
}
async function settle(o, result) {
  const d = result?.json || {},
    raw = Array.isArray(d.cards) ? d.cards : [];
  const pins = raw.map((x) => ({
    pin: String(x?.pin ?? '').trim(),
    serial: String(x?.serial_no ?? '').trim(),
  }));
  const rejected =
    result &&
    result.http < 500 &&
    d.status === false &&
    ['011', '012', '013', '401'].includes(String(d.code)) &&
    !raw.length &&
    !d.reference &&
    (d.amount==null || /^0+(\.0+)?$/.test(String(d.amount))) &&
    !d.data;
  const ok =
    raw.every((x) => typeof x?.pin === 'string' && ['number', 'string'].includes(typeof x.serial_no)) &&
    result?.ok &&
    result.http !== 202 &&
    [true, 'true', 'success', 'successful', 1, '1'].includes(d.status) &&
    pins.length === o.qty &&
    pins.every((x) => x.pin && x.serial && x.pin.length <= 256 && x.serial.length <= 128) &&
    new Set(pins.map((x) => x.serial)).size === o.qty &&
    new Set(pins.map((x) => x.pin)).size === o.qty &&
    (!d.card_type_id || String(d.card_type_id) === o.card_id) &&
    (!d.quantity || Number(d.quantity) === o.qty);
  const ref = String(d.reference || '').slice(0, 96) || null;
  if (!rejected) {
    const recovery = raw.length ? seal(JSON.stringify(raw)).map((v) => v.toString('base64')) : null;
    await pool.query(
      `UPDATE ${O} SET recovery=$2::jsonb,provider_ref=$3,reason=$4,state='review' WHERE ref=$1 AND state='processing'`,
      [o.ref, JSON.stringify(recovery), ref, ok ? 'Storing cards' : 'Provider delivery uncertain'],
    );
    if (!ok) return;
  }
  await tx(async (c) => {
    const held = await one(c, `SELECT * FROM ${O} WHERE ref=$1 FOR UPDATE`, [o.ref]);
    need(held.state === (ok ? 'review' : 'processing'), 'Already settled.', 409);
    const pay = await one(
      c,
      `SELECT status,amount_charged,balance_before::text b0,balance_after::text b1 FROM public.transactions WHERE request_id=$1 AND uid=$2 AND type='exampin' FOR UPDATE`,
      [o.ref, o.uid],
    );
    need(
      pay?.status === 'processing' && require('../server/settlement/providers').cents(pay.b0)!=null && require('../server/settlement/providers').cents(pay.b1)!=null && require('../server/settlement/providers').cents(pay.b0)-require('../server/settlement/providers').cents(pay.b1)===require('../server/settlement/providers').cents(pay.amount_charged) &&
        Math.round(pay.amount_charged * 100) === Math.round(o.unit * 100) * o.qty,
      'Transaction changed.',
      409,
    );
    if (ok) {
      const existing = await one(
        c,
        `SELECT 1 FROM public.epin_vouchers WHERE request_id=$1 AND uid=$2 LIMIT 1`,
        [o.ref, o.uid],
      );
      need(!existing, 'Existing delivery requires manual reconciliation.', 409);
      for (const card of pins) {
        const [cipher, iv, tag] = seal(card.pin);
        const stored = await c.query(
          `INSERT INTO public.epin_vouchers(request_id,uid,service_name,service_type,value,serial,instruction,pin_cipher,pin_iv,pin_tag,created_at,voucher_code,amount,status) VALUES($1,$2,$3,'exampin',$4,$5,NULL,$6,$7,$8,now(),$9,$10,'unused')`,
          [o.ref, o.uid, o.product, o.cost, card.serial, cipher, iv, tag,'exam_'+crypto.randomUUID(),o.unit],
        );
        need(stored.rowCount === 1, 'Storage requires review.', 409);
      }
    } else {
      const refund = await c.query('UPDATE public.users SET balance=balance+$1 WHERE uid=$2', [
        pay.amount_charged,
        o.uid,
      ]);
      need(refund.rowCount === 1, 'Refund requires review.', 409);
    }
    const state = ok ? 'success' : 'refunded';
    await c.query(
      `UPDATE public.transactions SET status=$2::text,amount_charged=CASE WHEN $2='refunded' THEN '0' ELSE amount_charged END,message=$3,reference=$4, balance_after=CASE WHEN $2='refunded' THEN balance_before ELSE balance_after END WHERE request_id=$1 AND uid=$5 AND type='exampin' AND status='processing'`,
      [o.ref, state, ok ? 'Exam PINs issued' : 'Exam PIN declined and refunded', ref || o.ref, o.uid],
    );
    await c.query(`UPDATE ${O} SET state=$2,recovery=NULL,reason=NULL WHERE ref=$1`, [o.ref, state]);
  });
}
const buy = wrap(async (req, res) => {
  const u = context(req),
    { order: o, newOrder } = await reserve(u, req.body || {});
  if (!newOrder) return send(res, o);
  let result;
  try {
    result = await provider.call({ card_type_id: o.card_id, quantity: String(o.qty) });
  } catch {}
  try {
    await settle(o, result);
  } catch (e) {
    console.warn('[Exam] Needs reconciliation', o.ref, e.code || 'unconfirmed');
  }
  const saved = await find(pool, u, o.client_ref);
  if (saved?.state === 'success' && u.channel === 'web')
    Promise.resolve()
      .then(() => req.app.locals.recordReferralTransaction?.(u.uid, Number((o.unit * o.qty).toFixed(2))))
      .catch(() => {});
  return send(res, saved || o);
});
web.get('/products', products);
web.post('/purchase', guard, buy);
web.get(
  '/my-pins',
  wrap(async (req) => {
    const u = context(req);
    const { rows } = await pool.query(
      `SELECT t.request_id,t.product AS card_name,t.units AS quantity,t.created_at,t.amount_charged,coalesce(o.state,t.status) AS status,(SELECT count(*)::int FROM public.epin_vouchers v WHERE v.request_id=t.request_id AND v.uid=t.uid AND v.service_type='exampin') AS issued FROM public.transactions t LEFT JOIN ${O} o ON o.ref=t.request_id WHERE t.uid=$1 AND t.type='exampin' AND coalesce(o.channel,'web')='web' ORDER BY t.created_at DESC LIMIT 100`,
      [u.uid],
    );
    return { grouped: rows };
  }),
);
web.post(
  '/view/:ref',
  guard,
  wrap(async (req) => {
    const u = context(req);
    await verify(u.uid, req.body.pin);
    const row = await one(
      pool,
      `SELECT 1 FROM public.transactions t LEFT JOIN ${O} o ON o.ref=t.request_id WHERE t.uid=$1 AND t.request_id=$2 AND t.type='exampin' AND t.status='success' AND coalesce(o.channel,'web')='web'`,
      [u.uid, req.params.ref],
    );
    need(row, 'Order not found.', 404);
    return { cards: await cards(u.uid, req.params.ref) };
  }),
);
api.get('/products', products);
api.post('/purchase', buy);
api.get(
  '/orders/:id',
  wrap(async (req, res) => {
    const order = await find(pool, context(req), code(req.params.id));
    need(order, 'Order not found.', 404);
    return send(res, order);
  }),
); // Restore only an already verified, complete encrypted delivery. No supplier call or debit.
web.retryStorage = async (ref) => {
  const o = await one(
    pool,
    `SELECT * FROM ${O} WHERE ref=$1 AND state='review' AND reason='Storing cards' AND created_at<now()-interval '1 minute'`,
    [ref],
  );
  need(o?.recovery?.length === 3, 'No verified delivery ready to recover. Refresh in one minute.', 409);
  const [pin_cipher, pin_iv, pin_tag] = o.recovery.map((v) => Buffer.from(v, 'base64'));
  const cards = JSON.parse(open({ pin_cipher, pin_iv, pin_tag }));
  await settle(o, { ok: true, http: 200, json: { status: true, cards, reference: o.provider_ref } });
  const row = await one(pool, `SELECT state FROM ${O} WHERE ref=$1`, [ref]);
  need(row.state === 'success', 'Not confirmed. Check the voucher schema and encryption key.', 409);
  return { status: row.state };
};
web.developer = api;
module.exports = web;
