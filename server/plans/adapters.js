'use strict';
// Fixed, documented routes only. Never follow a redirect with credentials.
const fetch = require('node-fetch');
const networks = { 1: 'MTN', 2: 'Glo', 3: '9mobile', 4: 'Airtel' };
const fastIds = { 1: 1, 2: 3, 3: 4, 4: 2 };
const clean = (s, n = 140) => {
  if (
    !['string', 'number'].includes(typeof s) ||
    !String(s).trim() ||
    String(s).length > n ||
    /[\u0000-\u001f]/.test(String(s))
  )
    throw Error('invalid_field');
  return String(s).trim();
};
const cash = (s) => {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(String(s))) throw Error('invalid_price');
  return Math.round(Number(s) * 100);
};
const network = (s) => {
  const label = clean(s)
    .toLowerCase()
    .replace(/[-_ ]?(nigeria|ng)$/, '');
  if (/^9mobile(?:\s*\(etisalat\))?$/.test(label)) return 3;
  const n =
    Object.keys(networks).find((k) => networks[k].toLowerCase() === label) ||
    (label === 'etisalat' || label === 't2' || label === '9mobile (etisalat)' ? '3' : null);
  if (!n) throw Error('unknown_network');
  return Number(n);
};
const fields = (raw, keys) =>
  Object.fromEntries(keys.filter((k) => raw[k] != null).map((k) => [k, clean(raw[k], 500)]));
function parse247(raw) {
  const id = clean(raw.plan_id, 40);
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(+id)) throw Error('invalid_plan_id');
  const day = clean(raw.day ?? raw.validity);
  const number = Number(raw.network_id);
  const named =
    raw.network != null && String(raw.network).trim()
      ? /^\d+$/.test(String(raw.network))
        ? Number(raw.network)
        : network(raw.network)
      : null;
  const mapped = named ?? number;
  if (!networks[mapped] || (raw.network_id != null && number !== mapped)) throw Error('invalid_network');
  return {
    code: id,
    network: mapped,
    volume: clean(raw.datasize ?? raw.volume),
    category: clean(raw.type),
    validity: /^\d+$/.test(day) ? day + ' days' : day,
    quote: cash(raw.price),
    telecom: null,
    available: raw.status == null || String(raw.status).toLowerCase() === 'active',
    metadata: fields({ ...raw, day, network: networks[mapped], datasize: raw.datasize ?? raw.volume }, [
      'plan_id',
      'day',
      'type',
      'network',
      'datasize',
      'price',
      'status',
    ]),
  };
}
function parseFast(raw, n) {
  if (
    raw.network != null &&
    (String(raw.network).match(/^\d+$/) ? Number(raw.network) !== fastIds[n] : network(raw.network) !== n)
  )
    throw Error('network_mismatch');
  return {
    code: clean(raw.plan_id, 100),
    network: n,
    volume: clean(raw.volume),
    category: clean(raw.type),
    validity: clean(raw.validity),
    quote: cash(raw.our_price),
    telecom: raw.telecom_price == null ? null : cash(raw.telecom_price),
    available: raw.status != null && clean(raw.status).toLowerCase() === 'active',
    metadata: fields(raw, [
      'plan_id',
      'volume',
      'type',
      'validity',
      'our_price',
      'telecom_price',
      'description',
      'sim',
      'wallet',
      'device',
      'status',
    ]),
  };
}
function failure(code, http = null, failed = 0) {
  return Object.assign(Error(code), { issue: code, http, failed });
}
const transport = async ({ url, method, body, authorization }) => {
  const c = new AbortController(),
    timer = setTimeout(() => c.abort(), 10000);
  try {
    const r = await fetch(url, {
      method,
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      redirect: 'manual',
      size: 6 * 1024 * 1024,
      signal: c.signal,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    return { http: r.status, data };
  } catch (e) {
    throw failure(e.name === 'AbortError' ? 'timeout' : 'network_error');
  } finally {
    clearTimeout(timer);
  }
};
function validate(records, parse) {
  const out = [];
  let failed = 0;
  for (const r of records) {
    try {
      const p = parse(r);
      if (p.quote <= 0) throw Error();
      out.push(p);
    } catch {
      failed++;
    }
  }
  if (failed) throw failure('invalid_records', 200, failed);
  return out;
}
const paths = ['/api/data_plans', '/api/data/data_plans'];
const providers = new Map();
function register(id, adapter) {
  if (
    providers.has(id) ||
    !['read', 'sale', 'history', 'key'].every((k) => typeof adapter[k] === 'function') ||
    !/^https:\/\/[a-z0-9.-]+$/.test(adapter.origin)
  )
    throw Error('Adapter registration failed');
  providers.set(id, adapter);
}
register('247api', {
  label: '247API',
  alias: 'VTU 2',
  origin: 'https://247api.com.ng',
  env: 'A247_API_KEY',
  key: () => process.env.A247_API_KEY || process.env.API_247_API_KEY,
  async read(call, settings) {
    if (!paths.includes(settings.path) || !['Bearer', 'Token'].includes(settings.auth))
      throw failure('choose_documented_route');
    const d = await call(settings.path);
    const list = Array.isArray(d) ? d : d?.data;
    if (
      !Array.isArray(list) ||
      d?.success === false ||
      d?.error ||
      /^(failed|error|false)$/i.test(String(d?.status))
    )
      throw failure('unrecognised_247_envelope', 200);
    if (
      [d?.count, d?.total, d?.meta?.total].some((n) => n != null && Number(n) !== list.length) ||
      d.next ||
      d.next_page_url
    )
      throw failure('incomplete_network', 200);
    return validate(list, parse247);
  },
  sale: ({ phone, code, reference, bypass, network, legacyPayload }) => ({
    phone,
    ...(legacyPayload ? { network, data_plan: code } : { plan: Number(code) }),
    bypass: Boolean(bypass),
    'request-id': reference,
  }),
  history: (call, ref) => call('/api/transaction/' + encodeURIComponent(ref)),
});
register('2fast', {
  label: '2FAST',
  alias: 'VTU 3',
  origin: 'https://2fast.com.ng',
  env: 'TWOFAST_API_KEY',
  key: () => require('../../lib/twofast').key(),
  async read(call, settings) {
    let out = [];
    for (const n of process.env.TWOFAST_9MOBILE === 'true' || settings.includeFourth
      ? [1, 4, 2, 3]
      : [1, 4, 2]) {
      const d = await call('/api/data-plans', { network: fastIds[n], limit: 1000 });
      if (
        (d?.status != null && String(d.status).toLowerCase() !== 'success') ||
        d?.success === false ||
        !Array.isArray(d?.data) ||
        d.error ||
        !d.data.length ||
        d.data.length >= 1000 ||
        d.next ||
        d.next_page_url ||
        [d.count, d.total, d.meta?.total].some((k) => k != null && Number(k) !== d.data.length) ||
        (d.network != null &&
          (/^\d+$/.test(String(d.network)) ? Number(d.network) !== fastIds[n] : network(d.network) !== n))
      )
        throw failure('incomplete_network', 200);
      out.push(...validate(d.data, (r) => parseFast(r, n)));
    }
    return out;
  },
  sale: ({ network, phone, code, reference }) => ({
    networkId: fastIds[network],
    planId: code,
    phoneNumber: phone,
    reference,
  }),
  history: (call, ref) => call('/api/transaction-history', { reference: ref }),
});
function resolveSettings(id, s = {}) {
  // Restore the original documented configuration only for unconfigured rows.
  return id === '247api' && !s.path ? { ...s, auth: 'Token', path: paths[0] } : s;
}
function client(id, settings = {}, io = transport) {
  if (!settings.reference) settings = resolveSettings(id, settings);
  const a = providers.get(id),
    key = a?.key()?.trim();
  if (!key) throw failure('key_missing');
  const scheme = id === '247api' ? settings.auth : 'Bearer';
  if (!['Token', 'Bearer'].includes(scheme)) throw failure('choose_auth');
  let requests = 0;
  async function call(path, body, sale = false) {
    let response;
    for (let i = 0; i < (sale ? 1 : 3); i++) {
      requests++;
      try {
        response = await io({
          url: a.origin + path,
          method: body ? 'POST' : 'GET',
          body,
          authorization: scheme + ' ' + key,
        });
        if (response.http === 200 && response.data != null) return response.data;
        const h = response.http;
        throw failure(
          h === 401 || h === 403
            ? 'authentication_rejected'
            : h >= 300 && h < 400
              ? 'redirect_refused'
              : h === 429
                ? 'rate_limited'
                : h === 200
                  ? 'invalid_json'
                  : 'upstream_http',
          h,
        );
      } catch (e) {
        if (
          sale ||
          i === 2 ||
          !(e.http >= 500 || ['timeout', 'network_error', 'rate_limited'].includes(e.issue))
        )
          throw e;
        if (io === transport) await new Promise((resolve) => setTimeout(resolve, 400 * (i + 1) ** 2));
      }
    }
  }
  return {
    get count() {
      return requests;
    },
    async catalogue() {
      try {
        const out = await a.read(call, settings);
        if (!out.length || out.length > 20000) throw failure('empty_or_oversized', 200);
        const seen = new Set();
        for (const p of out) {
          const k = id === '247api' ? p.code : p.network + ':' + p.code;
          if (seen.has(k)) throw failure('duplicate_plan', 200, 1);
          seen.add(k);
          if (JSON.stringify(p).includes(key) && key.length >= 8) throw failure('invalid_response', 200);
        }
        return out;
      } catch (e) {
        throw e.issue ? e : failure('invalid_structure', 200, 1);
      }
    },
    history: (ref) => a.history(call, ref),
    async purchase(order) {
      const r = await call('/api/data', a.sale(order), true);
      if (
        (r?.['request-id'] != null && r['request-id'] !== order.reference) ||
        (r?.reference != null && r.reference !== order.reference)
      )
        return { status: 'pending' };
      return r;
    },
  };
}
module.exports = { resolveSettings, networks, providers, register, client, paths, cash, transport, failure };
