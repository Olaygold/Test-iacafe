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
const key = (p) => require('./gateways').credential(p).value || '';
const ready = (p) => !!key(p) && ['VTU 2', 'VTU 3', 'VTU 4', '247 PIN'].includes(p);
async function call(p, ref, payload) {
  const fast = p === 'VTU 3';
  if (!ready(p)) return { http: 0, transport: 'credentials_unavailable' };
  if (
    !['VTU 2', 'VTU 3', '247 PIN'].includes(p) ||
    typeof ref !== 'string' ||
    (!/^[-A-Za-z0-9_.:]{1,120}$/.test(ref) &&
      !(p === 'VTU 2' && !payload && /^AIRTIME[|][a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(ref))) ||
    ['..', '.'].includes(ref)
  )
    return { http: 0, transport: 'unsupported_reference' };
  if (fast && !payload) {
    // Share the Transactions page's lookup, never its wallet action.
    try {
      return await require('../../API/utils/provider_amaksub').verifyTransaction(ref, { envelope: true });
    } catch (e) {
      return {
        http: e.isNetwork || e.isTimeout ? 0 : Number(e.httpStatus || e.status) || 0,
        b: e.body,
        transport: require('./attempt').reason(e),
      };
    }
  }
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
  if ([401, 403].includes(http)) return review('check_credentials');
  if (http === 404 || ([200, 400, 422].includes(http) && require('./attempt').missing(b)))
    return wait('reference_not_found');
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
  // 247 history: a matching receipt can have a failed envelope. This is
  // evidence about a provider order, NOT authority to credit a user wallet.
  if (history && ['VTU 2', '247 PIN'].includes(j.provider)) {
    const msg = clean([b.message, b.msg, b.response, b.api_response, d.message, d.response].join(' '));
    if (/authorization token|invalid (?:token|api key)|unauthori[sz]ed/.test(msg))
      return review('check_credentials');
    if (!j.ref || b['request-id'] !== j.ref) return wait('provider_request_id_missing');
    const states = [b.status, b.Status, d.status, d.Status].filter((v) => v != null).map(clean);
    if (states.some((v) => ['pending', 'processing', 'queued', 'in progress'].includes(v))) {
      if (
        b.token ||
        d.token ||
        states
          .slice(1)
          .some((v) => ['failed', 'refunded', 'reversed', 'successful', 'delivered', 'completed'].includes(v))
      )
        return review('conflicting_history');
      return wait('provider_processing');
    }
    if (['fail', 'failed'].includes(clean(b.status)) && clean(b.Status) === 'failed') {
      if (
        b.token ||
        d.token ||
        b.success === true ||
        d.success === true ||
        [d.status, d.Status].some((v) => v != null && !['fail', 'failed'].includes(clean(v))) ||
        /success|deliver|completed|gifted|approved/.test(msg)
      )
        return review('conflicting_history');
      if (/pending|processing|queued|duplicate|timeout|timed out/.test(msg))
        return wait('provider_uncertain');
      if (/server error/.test(msg)) return review('provider_failed_server_error_verify_refund');
      return review('provider_failed_verify_refund');
    }
    if (['refunded', 'refund', 'reversed'].includes(clean(b.status)))
      return review('provider_reports_reversal_verify_credit');
    if (clean(b.status) !== 'success') return wait('unrecognised_provider_status');
  }
  if (history && fast) {
    if (
      b.error ||
      b.success === false ||
      Number(b.code) >= 400 ||
      /invalid (token|key)|unauthori[sz]ed/i.test(String(b.message))
    )
      return review('history_lookup_failed');
    if (!d.reference) return wait('history_reference_missing');
    if (d.reference !== j.ref) return review('reference_mismatch');
    if (['fail', 'failed', 'error'].includes(clean(b.status))) return review('history_lookup_failed');
    if (clean(b.status) !== 'success') return wait('unrecognised_provider_status');
    if (['failed', 'fail', 'declined', 'rejected', 'cancelled', 'error'].includes(clean(d.status))) {
      if (
        b.token ||
        d.token ||
        [b.Status, d.Status].some((v) => /successful|completed|delivered/i.test(v)) ||
        /delivered|successful|completed/i.test([d.response, d.message].join(' '))
      )
        return review('conflicting_history');
      return review('provider_failed_verify_refund');
    }
    if (['pending', 'processing', 'queued'].includes(clean(d.status)))
      return b.token ||
        d.token ||
        [b.Status, d.Status].some((v) => /fail|success|deliver|complete|refund|revers/i.test(v))
        ? review('conflicting_history')
        : wait('provider_processing');
  }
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
  if (j.kind === 'data' && b.volume && d.volume && clean(b.volume) !== clean(d.volume))
    return review('volume_mismatch');
  if (j.kind === 'airtime' && (d.volume || b.volume)) return review('unexpected_volume');
  if (j.amount != null) {
    const amounts = [b.amount, d.amount].filter((v) => v != null);
    if (
      amounts.some((v) => !Number.isFinite(Number(v)) || Math.round(v * 100) !== Math.round(j.amount * 100))
    )
      return review('amount_mismatch');
    if (history && !amounts.length) return review('amount_missing');
  }
  if (
    history &&
    fast &&
    [b.amount, d.amount].some((v) => v != null && (!Number.isFinite(Number(v)) || Number(v) <= 0))
  )
    return review('amount_mismatch');
  if (history && fast && !d.status) return wait('no_status');
  const st = clean(
    fast
      ? (d.status ?? (!history ? b.status : ''))
      : (b.Status ?? d.Status ?? d.status ?? (!history ? b.status : '')),
  );
  const text = clean(
    [b.message, b.msg, d.message, b.api_response, b.response, d.response, d.api_response].join(' '),
  );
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
