'use strict';
const crypto = require('node:crypto');
const ready = () => /^[0-9a-f]{64}$/i.test(process.env.EPINS_KEY || '');
function reference(prefix, uid, id) {
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)
  )
    return null;
  return (
    prefix +
    '_' +
    crypto
      .createHash('sha256')
      .update(JSON.stringify([String(uid), id.toLowerCase()]))
      .digest('hex')
      .slice(0, 32)
  );
}
function parse(data, quantity, ref, http) {
  if (
    !Number.isInteger(http) ||
    http < 200 ||
    http >= 300 ||
    http === 202 ||
    String(data?.status || '').toLowerCase() !== 'success' ||
    data.error
  )
    return null;
  if ([data.request_id, data['request-id']].some((x) => x != null && String(x) !== ref)) return null;
  if (data.quantity != null && Number(data.quantity) !== quantity) return null;
  const parts = (s) => (typeof s === 'string' ? s.split(',').map((x) => x.trim()) : []);
  const pins = parts(data.pin),
    serials = parts(data.serial);
  if (
    [pins, serials].some(
      (a) =>
        a.length !== quantity ||
        new Set(a).size !== quantity ||
        a.some((v) => !v || v.length > 128 || /[<>\r\n]/.test(v)),
    )
  )
    return null;
  if (pins.some((pin) => !/^\d+$/.test(pin))) return null;
  return pins.map((pin, i) => ({ pin, serial: serials[i] }));
}
const aad = (channel, uid, id) => Buffer.from(JSON.stringify([channel, String(uid), id]));
async function store(pool, channel, uid, id, items) {
  if (!ready()) throw Error('Delivery key unavailable');
  const nonce = crypto.randomBytes(12),
    c = crypto.createCipheriv('aes-256-gcm', Buffer.from(process.env.EPINS_KEY, 'hex'), nonce);
  c.setAAD(aad(channel, uid, id));
  const encrypted = Buffer.concat([c.update(JSON.stringify(items)), c.final()]);
  await pool.query(
    'INSERT INTO cafe_ops.voucher_receipts(channel,uid,request_id,encrypted,nonce,tag) VALUES ($1,$2,$3,$4,$5,$6)',
    [channel, uid, id, encrypted, nonce, c.getAuthTag()],
  );
}
async function retrieve(pool, uid, id) {
  const { rows } = await pool.query(
    `SELECT encrypted,nonce,tag FROM cafe_ops.voucher_receipts r WHERE channel='developer' AND uid=$1 AND request_id=$2 AND EXISTS(SELECT 1 FROM api_transactions t WHERE t.uid::text=r.uid AND t.request_id=r.request_id AND t.category='epins' AND t.status='completed-api')`,
    [uid, id],
  );
  if (rows.length !== 1) return null;
  const { encrypted, nonce, tag } = rows[0],
    d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(process.env.EPINS_KEY, 'hex'), nonce);
  d.setAAD(aad('developer', uid, id));
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(encrypted), d.final()]).toString());
}
function pending(res, id) {
  return res
    .status(202)
    .json({
      success: false,
      status: 'processing',
      request_id: id,
      msg:
        'Delivery not confirmed. Funds remain reserved. Check your history and give support this reference before retrying: ' +
        id,
    });
}
module.exports = { ready, reference, parse, store, retrieve, pending };
