'use strict';
const fetch = require('node-fetch');
const check = (ok, msg, status = 400) => {
  if (!ok) throw Object.assign(Error(msg), { publicStatus: status });
};
function service(s) {
  s = String(s || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '');
  check(['dstv', 'gotv', 'startimes', 'showmax'].includes(s), 'Choose a TV provider.');
  return s;
}
function money(x) {
  const s = String(x ?? '').trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : 0;
}
async function call(path, payload) {
  const token = process.env.VTU_TOKEN?.trim();
  check(token, 'Cable TV is not configured. Contact support.', 503);
  const r = await fetch('https://vtu.ng/wp-json/api/v2/' + path, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    size: 1500000,
    signal: AbortSignal.timeout(20000),
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const j = await r.json();
  check(
    [200, 201].includes(r.status) && j && j.success !== false && !/^(failed|false|error)$/i.test(j.status),
    'Could not confirm with the TV provider. Check your details.',
    502,
  );
  return j;
}
function charge(cents, s, api = false) {
  return (cents - Math.round((cents * (s === 'startimes' ? 10 : api ? 8 : 6)) / 1000)) / 100;
}
async function variations(s) {
  s = service(s);
  const j = await call('variations/tv?service_id=' + s);
  const list = [j.content, j.data, j.variations, j].find(Array.isArray) || [];
  const plans = list
    .filter(Boolean)
    .map((p) => {
      const price = money(p.amount ?? p.price ?? p.selling_price ?? p.variation_amount ?? p.api_price);
      const variation_id = String(p.variation_id ?? p.variationId ?? p.id ?? '').trim();
      return {
        variation_id,
        name: String(
          p.name || p.plan_name || p.product_name || p.variation_name || p.package_bouquet || variation_id,
        ).slice(0, 140),
        price: price / 100,
        charge: charge(price, s),
      };
    })
    .filter((p) => p.variation_id && p.price > 0);
  check(
    plans.length && new Set(plans.map((x) => x.variation_id)).size === plans.length,
    'No confirmed packages. Try again later.',
    502,
  );
  return plans;
}
async function verify(s, id) {
  const service_id = service(s),
    customer_id = String(id || '').trim();
  check(/^\d{6,16}$/.test(customer_id), 'Check the smartcard, IUC or phone number.');
  const d = (await call('verify-customer', { service_id, customer_id })).data;
  check(
    typeof d?.customer_name === 'string' &&
      d.customer_name.trim() &&
      d.valid !== false &&
      !/^(invalid|failed|error)$/i.test(d.status) &&
      (d.customer_id == null || String(d.customer_id) === customer_id) &&
      (!d.service_id || d.service_id === service_id),
    'Could not verify that account.',
    422,
  );
  const amount = service_id === 'showmax' ? 0 : money(d.renewal_amount);
  return {
    service_id,
    customer_id,
    customer_name: d.customer_name.trim().slice(0, 150),
    renewal_amount: amount / 100,
    renewal_charge: charge(amount, service_id),
    current_variation: d.variation_id == null ? null : String(d.variation_id),
  };
}
async function quote(b, api = false) {
  const service_id = service(b.service_id),
    variation_id = String(b.variation_id ?? ''),
    subscription_type = b.subscription_type || 'change';
  check(
    ['renew', 'change'].includes(subscription_type) && variation_id,
    'Choose a package and subscription type.',
  );
  const a = await verify(service_id, b.customer_id);
  const p = (await variations(service_id)).find((x) => x.variation_id === variation_id);
  check(p, 'Package unavailable. Verify again.', 409);
  const renew = subscription_type === 'renew';
  check(
    !renew ||
      (a.renewal_amount > 0 &&
        (a.current_variation ? a.current_variation === variation_id : p.price === a.renewal_amount)),
    'Check the current package or choose Change.',
  );
  const amount = renew ? a.renewal_amount : p.price;
  check(
    (api && b.amount == null) || money(b.amount) === money(amount),
    'Price changed. Verify your TV account again.',
    409,
  );
  if (!api) check(b.customer_name === a.customer_name, 'Account changed. Verify again.', 409);
  return {
    payload: {
      service_id,
      customer_id: a.customer_id,
      variation_id,
      subscription_type,
      ...(renew ? { amount } : {}),
    },
    amount,
    due: charge(money(amount), service_id, api),
    name: a.customer_name,
    package: p.name,
  };
}
async function send(q, request_id) {
  try {
    const j = await call('tv', { ...q.payload, request_id }),
      d = j.data;
    if (
      d?.request_id !== request_id ||
      ['customer_id', 'variation_id', 'service_id'].some(
        (k) => d[k] != null && String(d[k]) !== q.payload[k],
      ) ||
      (d.amount != null && money(d.amount) !== money(q.amount))
    )
      return 'pending';
    if (
      ['completed-api', 'success', 'completed'].includes(d.status) &&
      !/(pending|processing|failed|error)/i.test(j.status || '')
    )
      return 'success';
    if (['failed', 'failed-api'].includes(d.status)) return 'refunded';
  } catch {}
  return 'pending';
}
function fail(res, e) {
  return res
    .status(e.publicStatus || 503)
    .json({
      success: false,
      msg: e.publicStatus ? e.message : 'Could not complete the TV check. Check history before retrying.',
    });
}
function result(res, request_id, status, due) {
  return res
    .status(status === 'success' ? 200 : status === 'refunded' ? 422 : 202)
    .json({
      success: status === 'success',
      status,
      request_id,
      amount_charged: due,
      trx: { status, amount_charged: due },
      msg:
        status === 'success'
          ? 'Subscription confirmed.'
          : status === 'refunded'
            ? 'Subscription declined. Wallet refunded.'
            : 'Delivery unconfirmed. Check history and contact support before paying again.',
    });
}
module.exports = { check, variations, verify, quote, send, fail, result };
