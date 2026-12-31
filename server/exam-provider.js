'use strict';
const fetch = require('node-fetch'),
  { need } = require('./rate-book');
const token = () => String(process.env.EXAMPIN_TOKEN || '').trim();
const configured = () => ({
  provider: !!token(),
  vault: /^[0-9a-f]{64}$/i.test(process.env.EPINS_KEY || ''),
});
const base = 'https://www.naijaresultpins.com/api/v1';
async function call(payload) {
  need(token(), 'Set the live EXAMPIN_TOKEN on the server.', 503);
  const resp = await fetch(base + (payload ? '/exam-card/buy' : ''), {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token(),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    size: 2000000,
    timeout: 22000,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const json = await resp.json().catch(() => null);
  return { ok: resp.ok, http: resp.status, json };
}
function cents(v) {
  const s = String(v ?? '')
    .trim()
    .replace(/^(?:NGN|₦)\s*/i, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2}0*)?$/.test(s)) return null;
  const k = Math.round(Number(s.replaceAll(',', '')) * 100);
  return k > 0 && k <= 100000000 ? k : null;
}
async function fetchOffers() {
  let r;
  try {
    r = await call();
  } catch (e) {
    need(false, e.safe ? e.message : 'NaijaResultPins did not respond. No prices changed.', 502);
  }
  need(r.ok, `NaijaResultPins HTTP ${r.http}. Verify the live token and API access.`, 502);
  const data = Array.isArray(r.json) ? r.json : r.json?.data;
  need(
    Array.isArray(data) && data.length > 0 && data.length < 500,
    'Provider did not return an exam product list.',
    502,
  );
  const ids = new Set();
  return data.map((p, i) => {
    const id = String(p?.card_type_id ?? '').trim(),
      name = String(p?.card_name ?? '').trim(),
      cost = cents(p?.unit_amount),
      status = String(p?.availability ?? 'Unknown').trim();
    need(
      /^[\w.-]{1,60}$/.test(id) && name && name.length <= 200 && !ids.has(id),
      `Invalid or duplicate card in row ${i + 1}.`,
      502,
    );
    ids.add(id);
    return {
      id,
      name,
      cost: cost ? cost / 100 : null,
      status: status.slice(0, 60),
      stock: !!cost && /^(in stock|available)$/i.test(status),
    };
  });
}
const fresh = (s) => s.fetched && Date.now() - new Date(s.fetched).getTime() < 86400000;
function available(s, p) {
  const x = s.offers.find((o) => o.id === p.id);
  return !!(
    p.active &&
    fresh(s) &&
    x?.stock &&
    x.name === p.name &&
    x.cost === p.cost &&
    p.web >= x.cost &&
    p.api >= x.cost
  );
}
module.exports = { call, configured, cents, fetchOffers, fresh, available };
