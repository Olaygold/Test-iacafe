'use strict';
const tv = require('../../lib/tv'),
  orders = require('./_createOrder');
exports.variations = async (res, s) => {
  try {
    return res.json({ success: true, data: (await tv.variations(s)).map(({ charge, ...p }) => p) });
  } catch (e) {
    return tv.fail(res, e);
  }
};
exports.verify = async (res, s, id) => {
  try {
    const { renewal_charge, ...data } = await tv.verify(s, id);
    return res.json({ success: true, data });
  } catch (e) {
    return tv.fail(res, e);
  }
};
exports.create = async (req, res) => {
  if (!/^(true|1|yes|on)$/i.test(process.env.FULFILL_UPSTREAM?.trim() || ''))
    return require('../../lib/unavailable')(req, res);
  const b = { ...req.query, ...req.body },
    uid = req.api?.uid,
    request_id = b.request_id || b.requestId || b.ref;
  let r;
  try {
    tv.check(
      uid && typeof request_id === 'string' && request_id.trim() && request_id.length <= 128,
      'Provide a unique request_id.',
    );
    const q = await tv.quote(
      {
        ...b,
        service_id: b.service_id || b.provider || b.serviceId,
        customer_id: b.customer_id || b.smartcard || b.iuc || b.customerId,
        variation_id: b.variation_id || b.variationId || b.plan_id,
      },
      true,
    );
    const ref = 'TV' + require('crypto').randomUUID().replaceAll('-', '');
    r = await orders.createOrder({
      uid,
      request_id,
      category: 'cable',
      product_name: 'Cable TV',
      service_id: q.payload.service_id,
      customer_id: q.payload.customer_id,
      variation_id: q.payload.variation_id,
      baseAmount: q.amount,
      discountPercent: q.payload.service_id === 'startimes' ? 0.01 : 0.008,
      meta_data: {
        provider: 'vtu',
        provider_request_id: ref,
        subscription_type: q.payload.subscription_type,
      },
    });
    tv.check(!r.duplicate, 'Duplicate request. Check order status.', 409);
    tv.check(r.ok, 'Insufficient funds.', 402);
    let status = await tv.send(q, ref);
    if (status === 'success' && !(await orders.updateStatus(uid, request_id, 'completed-api', {})))
      status = 'pending';
    if (status === 'refunded' && !(await orders.refund(uid, request_id, 'provider_declined')).ok)
      status = 'pending';
    return tv.result(res, request_id, status, r.amount_charged);
  } catch (e) {
    return r?.ok ? tv.result(res, request_id, 'pending', r.amount_charged) : tv.fail(res, e);
  }
};
