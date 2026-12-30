'use strict';
const { createHmac, timingSafeEqual } = require('node:crypto');
const { one, event } = require('./store'),
  { networks } = require('./adapters'),
  orders = require('./orders');
// The signed event, not the URL or an IP address, authenticates the outcome.
function authentic(raw, signature, secret) {
  const m = /^t=(\d{10}),v1=([a-fA-F0-9]{64})$/.exec(signature || '');
  if (!secret || !m || !Buffer.isBuffer(raw) || Math.abs(Date.now() / 1000 - Number(m[1])) > 300)
    return false;
  return timingSafeEqual(
    createHmac('sha256', secret)
      .update(m[1] + '.')
      .update(raw)
      .digest(),
    Buffer.from(m[2], 'hex'),
  );
}
module.exports = (pool) => async (req, res) => {
  try {
    if (!authentic(req.body, req.get('X-2Fast-Signature'), process.env.TWOFAST_WEBHOOK_SECRET))
      return res.sendStatus(401);
    let d;
    try {
      d = JSON.parse(req.body.toString());
    } catch {
      return res.sendStatus(400);
    }
    if (d?.service === 'airtime' && /^G[a-f0-9]{32}$/.test(d['request-id'])) {
      await require('../../lib/gifts').airEvent(pool, d);
      return res.sendStatus(200);
    }
    if (d?.service === 'airtime' && /^A[a-f0-9]{32}$/.test(d['request-id']))
      return res.sendStatus((await require('../../lib/airDelivery').event(pool, d)) ? 200 : 202);
    if (d?.service === 'airtime') {
      await require('../hub/automation').airEvent(pool, d);
      return res.sendStatus(200);
    }
    if (d?.service !== 'data' || !/^D[0-9a-f]{32}$/.test(d['request-id'])) return res.sendStatus(204);
    const r = await one(
      pool,
      'select o.*,c.state from cafe_ops.dp_orders o join cafe_ops.dp_checks c using(reference) where reference=$1',
      [d['request-id']],
    );
    if (!r || r.snapshot.provider !== '2fast') return res.sendStatus(204);
    const o = r.snapshot;
    const same = (x, y) => typeof x === 'string' && x.trim().toLowerCase() === y.trim().toLowerCase();
    const match =
      same(d.network, networks[o.network]) &&
      same(d.volume, o.volume) &&
      same(d.type, o.category) &&
      typeof d.phone_number === 'string' &&
      d.phone_number.slice(-10) === o.phone.slice(-10);
    const state =
      d.event === 'transaction.success' && d.status === 'success'
        ? 'delivered'
        : d.event === 'transaction.failed' && d.status === 'fail'
          ? 'refunded'
          : null;
    if (!state) return res.sendStatus(204);
    if (!match || (r.state !== 'pending' && r.state !== state)) {
      await event(pool, 'alert', '2fast', 'Conflicting signed event · verify manually', '2fast', r.id, {
        reference: r.reference,
      });
      return res.sendStatus(202);
    }
    if (r.state === 'pending') await orders.finish(pool, r, { state });
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(503);
  }
};
