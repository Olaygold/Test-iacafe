'use strict';
const fetch = require('node-fetch');
const nets = ['', 'mtn', 'glo', '9mobile', 'airtel'];
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
function phone(v) {
  const s = String(v ?? '')
    .trim()
    .replace(/[ ()-]/g, '')
    .replace(/^\+?234/, '0');
  return /^0[789]\d{9}$/.test(s) ? s : '';
}
function key(p) {
  const e = process.env;
  return String(
    p === '247 PIN'
      ? e.API247_KEY || e.A247_API_KEY || e.API_247_KEY || e.API247_TOKEN || ''
      : p === 'VTU 2'
        ? e.A247_API_KEY || e.API_247_API_KEY || ''
        : p === 'VTU 3'
          ? e.TWOFAST_API_KEY || e.AMAKSUB_API_KEY || ''
          : p === 'VTU 4'
            ? e.RBS_API_KEY || ''
            : '',
  ).trim();
}
const ready = (p) => !!key(p) && ['VTU 2', 'VTU 3', 'VTU 4', '247 PIN'].includes(p);
async function call(p, ref, payload) {
  const fast = p === 'VTU 3';
  if (
    !ready(p) ||
    !['VTU 2', 'VTU 3', '247 PIN'].includes(p) ||
    !/^[-A-Za-z0-9_.:]{1,120}$/.test(ref) ||
    ['..', '.'].includes(ref)
  )
    return { http: 0 };
  const url =
    (fast ? 'https://2fast.com.ng/api/' : 'https://247api.com.ng/api/') +
    (payload ? payload.path : fast ? 'transaction-history' : 'transaction/' + encodeURIComponent(ref));
  const ctrl = new AbortController(),
    t = setTimeout(() => ctrl.abort(), payload ? 45000 : 10000);
  try {
    const r = await fetch(url, {
      method: payload || fast ? 'POST' : 'GET',
      headers: {
        Authorization: (fast ? 'Bearer ' : 'Token ') + key(p),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: ctrl.signal,
      size: 262144,
      body: payload ? JSON.stringify(payload.body) : fast ? JSON.stringify({ reference: ref }) : undefined,
    });
    return { http: r.status, b: await r.json().catch(() => null) };
  } catch (e) {
    return { http: 0, transport: require('./attempt').reason(e) };
  } finally {
    clearTimeout(t);
  }
}
async function send(j) {
  const { provider: p, ref, phone: ph, network, kind, code } = j;
  if (kind !== 'data') throw Error('Use airtime route');
  const n = nets.indexOf(network);
  if (n < 1) throw Error('network');
  if (p === 'VTU 4') {
    const r = require('../../API/utils/provider_registry');
    return {
      http: 200,
      b: await r.getProvider(p).buyData({
        network: r.mapNetwork(p, n),
        phone: ph,
        data_plan: code,
        request_id: ref,
        bypass: false,
      }),
    };
  }
  const body =
    p === 'VTU 3'
      ? {
          networkId: [0, 1, 3, 4, 2][n],
          phoneNumber: ph,
          reference: ref,
          planId: String(code),
        }
      : {
          network: n,
          phone: ph,
          'request-id': ref,
          bypass: false,
          data_plan: Number(code),
        };
  return call(p, ref, { path: kind, body });
}
function classify(j, r, history = true) {
  const { b, http } = r || {},
    wait = (reason) => ({ state: 'pending', reason }),
    review = (reason) => ({ state: 'review', reason });
  if (!http) return wait(r?.transport || 'no_response');
  if (http === 404 || require('./attempt').missing(b)) return wait('reference_not_found');
  if ([401, 403].includes(http)) return review('check_credentials');
  if (http !== 200 && !(http === 201 && !history)) return wait('http_' + http);
  if (!b || typeof b !== 'object' || Array.isArray(b)) return wait('invalid_response');
  const fast = j.provider === 'VTU 3',
    d = b.data && typeof b.data === 'object' ? b.data : {};
  const refs = [
    b.reference,
    d.reference,
    b['request-id'],
    d['request-id'],
    b.request_id,
    d.request_id,
  ].filter((v) => v != null);
  if (refs.some((v) => String(v) !== j.ref)) return review('reference_mismatch');
  if (history && (clean(b.status) !== 'success' || (fast ? d.reference : b['request-id']) !== j.ref))
    return wait('no_matching_receipt');
  if (!refs.length) return wait('reference_missing');
  const who = [d.beneficiary, b.beneficiary, d.phone, b.phone, d.phoneNumber, b.phoneNumber].filter(
    (v) => v != null,
  );
  if (j.phone && who.some((v) => !phone(v) || phone(v) !== phone(j.phone)))
    return review('beneficiary_mismatch');
  if (fast && history && (!d.beneficiary || !j.phone)) return review('beneficiary_missing');
  const net = clean(d.network ?? b.network ?? d.networkId ?? b.networkId);
  if (net && j.network) {
    const id = nets.indexOf(j.network);
    if (net !== j.network && net !== String(fast ? [0, 1, 3, 4, 2][id] : id))
      return review('network_mismatch');
  }
  if (fast && history && !net) return review('network_missing');
  const type = clean(d.type ?? b.type);
  if (
    j.kind === 'airtime' &&
    type &&
    !['vtu', 'airtime', 'share & sell', 'awoof', 'betagist', 'sns'].includes(type)
  )
    return review('type_mismatch');
  if (j.kind === 'data' && type && /airtime|electric|cable|voucher|recharge/.test(type))
    return review('type_mismatch');
  if (j.kind === 'data' && j.product && d.volume) {
    const size = (x) =>
      clean(x)
        .replace(/\s+/g, '')
        .match(/\d+(?:\.\d+)?[gm]b/)?.[0];
    if (size(j.product) && size(j.product) !== size(d.volume)) return review('volume_mismatch');
  }
  if (j.kind === 'airtime' && (d.volume || b.volume)) return review('unexpected_volume');
  if (j.amount != null) {
    const amounts = [b.amount, d.amount].filter((v) => v != null);
    if (
      amounts.some((v) => !Number.isFinite(Number(v)) || Math.round(v * 100) !== Math.round(j.amount * 100))
    )
      return review('amount_mismatch');
    if (history && !amounts.length) return review('amount_missing');
  }
  if (history && fast && !d.status) return wait('no_status');
  const st = clean(
    fast
      ? (d.status ?? (!history ? b.status : ''))
      : (b.Status ?? d.Status ?? d.status ?? (!history ? b.status : '')),
  );
  const text = clean([b.message, d.message, b.api_response, b.response, d.response].join(' '));
  const flags = [b.Status, d.Status, d.status].filter((x) => x != null).map(clean);
  const bad =
    /pending|queue|processing|timeout|duplicate|not found|in progress|requery|uncertain|await/.test(text) ||
    [102, 202, 408, 409, 429].includes(+b.code);
  if (bad || !st || b.error || d.error || b.success === false || d.success === false || Number(b.code) >= 400)
    return wait('unconfirmed');
  if (
    ['refunded', 'reversed'].includes(st) &&
    history &&
    !b.token &&
    !d.token &&
    !/partial|dispute|not |unable|unsuccess|failed|declin|reject/.test(text) &&
    who.length &&
    j.phone &&
    j.amount != null &&
    flags.every((x) => ['refunded', 'reversed'].includes(x)) &&
    !/success|deliver|gifted|completed/.test(text)
  )
    return { state: 'reversed', reason: 'provider_reversal' };
  if (['failed', 'declined', 'rejected', 'reversed', 'refunded'].includes(st))
    return history ? review('check_non_delivery') : wait('verify_decline');
  const positive = (x) => ['successful', 'success', 'completed', 'delivered', 'approved'].includes(x);
  if (
    !positive(st) ||
    !flags.every(positive) ||
    !positive(clean(b.status ?? st)) ||
    /fail|\bnot\b|unsuccess|refund|revers|error|reject|cancel|insufficient/.test(text)
  )
    return wait('conflicting_or_pending');
  if (['epin', 'epins'].includes(j.kind) || j.kind === 'electricity' || b.token || d.token)
    return review('check_private_delivery');
  if (
    !history &&
    ((!b.Status && !d.status && !d.Status) || (j.amount != null && b.amount == null && d.amount == null))
  )
    return wait('verify_envelope');
  return { state: 'delivered', reason: history ? 'verified_receipt' : 'provider_confirmed' };
}
module.exports = { nets, phone, ready, call, send, classify };
