'use strict';
const { createHash } = require('node:crypto');
const text = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const clean = (v) => text(v).replace(/[\s_-]/g, '');
const cents = (v) => {
  if (!['string', 'number'].includes(typeof v) || !/^\d{1,12}(?:\.\d{1,2}0*)?$/.test(String(v)))
    return null;
  return Math.round(Number(v) * 100);
};
const phone = (v) => {
  const p = String(v ?? '').replace(/^\+?234/, '0');
  return /^0[789]\d{9}$/.test(p) ? p : null;
};
const aliases = {
  jossefey: 'jo',
  '247api': '247',
  vtu2: '247',
  a247: '247',
  vmvtu2: 'pins',
  '2fast': 'fast',
  amaksub: 'fast',
  vtu3: 'fast',
  vtu4: 'rbs',
  rbs: 'rbs',
  rbsapi: 'rbs',
  vtu: 'vtu',
  vtu1: 'vtu',
  'vtu.ng': 'vtu',
  jo: 'jo',
  josseyfey: 'jo',
  jossyfey: 'jo',
  ck: 'ck',
  clubkonnect: 'ck',
  naijaresultpins: 'exam',
  autosync: 'autosync',
  exosupplier: 'exo',
  smm: 'exo',
  pluzzpay: 'pluzzpay',
  aspfiy: 'aspfiy',
};
const registry = {};
function adapter(id, label, services, method, url, auth, ref, parse) {
  registry[id] = { id, label, services, method, url, auth, ref, parse, gap: 10, max: 12 };
}
adapter(
  '247',
  '247API · VTU 2',
  ['data', 'airtime', 'electricity'],
  'GET',
  'https://247api.com.ng/api/transaction/',
  'Token',
  'request-id',
  parse247,
);
adapter(
  'fast',
  '2FAST · VTU 3',
  ['data', 'airtime'],
  'POST',
  'https://2fast.com.ng/api/transaction-history',
  'Bearer',
  'reference',
  parseFast,
);
adapter(
  'vtu',
  'VTU.ng · VTU 1',
  ['tv', 'cable', 'airtime', 'data', 'betting'],
  'POST',
  'https://vtu.ng/wp-json/api/v2/requery',
  'Bearer',
  'request_id',
  parseVTU,
);
adapter(
  'ck',
  'ClubKonnect',
  ['data'],
  'GET',
  'https://www.nellobytesystems.com/APIQueryV1.asp',
  'UserID + APIKey',
  'RequestID',
  parseCK,
);
for (const [key, name, services, mode] of [
  ['contract', 'Amaksub contract', ['airtime'], 'Contract ledger / manual; not 2FAST history'],
  ['rbs', 'RBS · VTU 4', ['data'], 'Manual receipt'],
  ['pins', '247API recharge cards', ['epin', 'epins'], 'Voucher reconciliation; never infer PINs'],
  ['exam', 'NaijaResultPins', ['exampin'], 'Encrypted inventory and storage recovery'],
  ['jo', 'Jossyfey', ['data'], 'Merchant ledger review'],
  ['autosync', 'AutoSync', ['electricity'], 'Power notice + token recovery'],
  ['power', 'Electricity', ['electricity'], 'Native power reconciliation'],
  ['exo', 'EXO', ['smm'], 'Native order status / partial settlement'],
  ['pluzzpay', 'PluzzPay', ['deposit', 'withdrawal'], 'Payment callback'],
  ['aspfiy', 'Aspfiy', ['deposit', 'withdrawal'], 'Payment callback'],
  ['a2c', 'Airtime conversion', ['a2c'], 'OTP / SMS reconciliation'],
  ['gift', 'Giveaway', ['giveaway'], 'Reserved claim lifecycle'],
  [
    'bank',
    'Bank funding / virtual accounts',
    ['fund', 'deposit'],
    'PluzzPay or Aspfiy callback; no guessed lookup',
  ],
  ['tickets', 'Tickets', ['ticket', 'tickets'], 'Ticket ledger and native processing'],
  ['smmweb', 'Social panel · web', ['smm'], 'Separate SMM merchant; native order tools'],
  ['transfers', 'Transfers / Wealth Trading', ['transfer'], 'Internal ledger review'],
  ['rewards', 'Spin / referrals', ['spin', 'referral'], 'Internal accounting'],
  ['local', 'Internal / other', ['manual'], 'Ledger or manual review'],
])
  registry[key] = { id: key, label: name, services, mode };
registry.power.native = true;
registry.exo.native = true;
function route(x) {
  const api = x.source === 'api',
    s = text(x.service),
    id = Object.hasOwn(aliases, clean(x.vendor)) ? aliases[clean(x.vendor)] : 'local';
  if (s === 'electricity' && (x.settlement === 'webhook' || clean(x.vendor) === 'vtu5'))
    return 'autosync';
  if (/epin|recharge.card/.test(s)) return 'pins';
  if (/exampin/.test(s)) return 'exam';
  if (/smm/.test(s)) return api ? 'exo' : 'smmweb';
  if (/giveaway|gift_claim/.test(s)) return 'gift';
  if (/ticket/.test(s)) return 'tickets';
  if (/spin|referral/.test(s)) return 'rewards';
  if (/transfer/.test(s)) return 'transfers';
  if (id === 'local' && /deposit|funding/.test(s)) return 'bank';
  if (/a2c|airtime.to.cash|airtime_cash/.test(s)) return 'a2c';
  if (/electric/.test(s) && id !== '247') return id === 'autosync' ? id : 'power';
  if (!api && s === 'airtime' && id === 'fast') return 'contract';
  if (id === 'local' && !x.vendor && /^CK_/.test(x.client_ref) && s === 'data') return 'ck';
  return id;
}
const env = (k) => String(process.env[k] || '').trim();
function key(id) {
  switch (id) {
    case '247':
      if (env('A247_BASE') && env('A247_BASE').replace(/\/+$/, '') !== 'https://247api.com.ng') return '';
      return env('A247_API_KEY') || env('API_247_API_KEY');
    case 'fast': {
      const b = env('TWOFAST_BASE') || env('AMAKSUB_BASE');
      if (b && !b.includes('supabase.co') && b.replace(/\/+$/, '') !== 'https://2fast.com.ng/api')
        return '';
      return env('TWOFAST_API_KEY') || env('AMAKSUB_API_KEY') || env('AMAKSUB_CONTRACT_ID');
    }
    case 'vtu':
      if (
        env('VTU_API_BASE') &&
        env('VTU_API_BASE').replace(/\/+$/, '') !== 'https://vtu.ng/wp-json/api/v2'
      )
        return '';
      return env('VTU_TOKEN').replace(/^Bearer\s+/i, '');
    case 'ck':
      return env('CLUBKONNECT_USER_ID') && env('CLUBKONNECT_API_KEY');
    default:
      return '';
  }
}
function account(id) {
  const k = key(id);
  return k
    ? createHash('sha256')
        .update(id + ':' + k)
        .digest('hex')
    : null;
}
const validRef = (v) => typeof v === 'string' && /^[A-Za-z0-9][\w.:|-]{0,149}$/.test(v);
const result = (state, reason) => ({ state, reason });
const review = (s) => result('review', s),
  retry = (s) => result('retry', s);
function parse247(b) {
  if (b.status === 'success' && b.Status === 'successful') return result('delivered', 'matched_success');
  if (
    b.status === 'fail' &&
    b.Status === 'failed' &&
    b.response === 'TRANSACTION FAILED' &&
    (!b.api_response || b.api_response === b.response)
  )
    return result('failed', '247_confirmed_failure');
  if (['fail', 'failed'].includes(text(b.status)) && text(b.Status) === 'failed')
    return review('unverified_failure');
  return retry('unverified_247_state');
}
function parseFast(b) {
  const d = b.data;
  if (b.source !== 'wallet_history' || !d) return retry('unknown_history_source');
  if (b.status === 'success' && d.status === 'Successful') return result('delivered', 'matched_success');
  if (
    b.status === 'failed' &&
    d.status === 'failed' &&
    d.response === 'Insufficient wallet balance. Please fund your wallet.' &&
    d.type === 'GIFTING' &&
    d.route === 'Wallet' &&
    d.channel === 'Api' &&
    cents(d.fee) === 0
  )
    return result('failed', 'fast_wallet_declined');
  return (b.status === 'success' && d.status === 'failed') ||
    (b.status === 'failed' && d.status === 'Successful')
    ? review('contradictory_history')
    : retry('unverified_fast_state');
}
function parseVTU(b) {
  // routes/requery.js maps this exact VTU status; cancellation/refund variants require reconciliation.
  if (
    b.data?.status === 'failed' &&
    (!b.code || b.code === 'failed') &&
    (!b.status || b.status === 'failed')
  )
    return result('failed', 'vtu_declined');
  return ['completed-api', 'completed', 'success'].includes(text(b.data?.status))
    ? result('delivered', 'vtu_reports_delivery')
    : retry('vtu_review');
}
function parseCK(b) {
  return text(b.orderstatus || b.status) === 'order_completed' && String(b.statuscode) === '200'
    ? result('delivered', 'ck_reports_delivery')
    : retry('ck_review');
}
function normalize(j, http, b) {
  const r = registry[j.provider];
  if (!r?.parse) return review('manual_route');
  if (!http) return retry('network_or_timeout');
  if ([401, 403].includes(http)) return review('authentication');
  if (http === 429) return retry('rate_limit');
  if (http >= 500 || http === 408) return retry('server_error');
  if (http === 404) return retry('not_found_unconfirmed');
  if (http !== 200 || !b || typeof b !== 'object' || Array.isArray(b)) return retry('invalid_response');
  const d = b.data || {};
  const words = [b.response, b.api_response, b.message, b.error, b.msg, d.message, d.response, d.error]
    .filter((x) => typeof x === 'string')
    .join(' ');
  if (/unauthori|invalid (?:key|token)|authentication|permission denied/i.test(words))
    return review('authentication');
  if (
    /server error|time[ -]?out|timed out|network error|try again|maintenance|temporar|service unavailable|gateway|connection error|system error|unreachable|rate limit|too many requests/i.test(
      words,
    )
  )
    return retry('server_error');
  if (/not found|does not exist|no transaction/i.test(words)) return retry('not_found_unconfirmed');
  const states = [b.status, b.Status, d.status, d.Status].filter((v) => v != null).map(text);
  if (
    states.some((s) => /pending|process|queue|hold|progress|initiated/.test(s)) ||
    /pending|processing|requery|in progress|laplace/i.test(words)
  )
    return retry('still_processing');
  const echo = {
    fast: d.reference,
    247: b['request-id'],
    vtu: d.request_id,
    ck: b.requestid ?? b.RequestID,
  }[j.provider];
  if (
    !j.ref ||
    echo !== j.ref ||
    [b['request-id'], b.request_id, b.reference, d.reference, d.request_id, d['request-id']].some(
      (x) => x != null && x !== j.ref,
    )
  )
    return echo == null ? retry('missing_echo') : review('reference_mismatch');
  if (b.pending || d.pending || b.processing || d.processing) return retry('still_processing');
  if (
    b.error ||
    d.error ||
    b.success === false ||
    d.success === false ||
    /revers|refund|disput|partial|duplicate|cancel|already|uncertain/i.test(
      words + ' ' + states.join(' '),
    )
  )
    return review('conflicting_or_reversal');
  const out = r.parse(b);
  if (['failed', 'delivered'].includes(out.state)) {
    const fail = out.state === 'failed';
    if (
      (j.provider === 'fast' || j.provider === '247') &&
      [b.code, b.status_code, d.code, d.status_code].some((k) => k != null && String(k) !== '200')
    )
      return review('unverified_code');
    if (
      fail
        ? b.success === true ||
          d.success === true ||
          b.token ||
          d.token ||
          b.delivered ||
          d.delivered ||
          /success|deliver|complete|gifted|credited|approved/i.test(words) ||
          states.some((v) => v !== 'failed' && !(j.provider === '247' && v === 'fail'))
        : /fail|error|not |declin|unsuccess|reject|insufficient/i.test(words) ||
          states.some(
            (v) =>
              !['success', 'successful', 'completed', 'completed-api', 'order_completed'].includes(v),
          )
    )
      return review('conflicting_signals');
  }
  return out;
}
function evidence(j, http, b) {
  const n = normalize(j, http, b),
    d = b?.data || {};
  const safe = (v) => (typeof v === 'string' && /^[a-z _-]{1,28}$/i.test(v) ? v : null);
  return {
    ...n,
    http,
    outer: safe(b?.status),
    inner: safe(j.provider === '247' ? b?.Status : d.status),
    hasToken: !!(b?.token || d.token),
    match:
      !!j.ref &&
      { fast: d.reference, 247: b?.['request-id'], vtu: d.request_id, ck: b?.requestid ?? b?.RequestID }[
        j.provider
      ] === j.ref,
  };
}
async function lookup(j, transport = global.fetch) {
  const a = registry[j.provider],
    token = key(j.provider);
  if (!a?.parse || !a.services.includes(j.service) || !validRef(j.ref))
    return { issue: 'unsupported_route' };
  if (!token) return { issue: 'credential_or_base_unverified' };
  if (j.bound && j.bound.account !== account(j.provider)) return { issue: 'account_changed' };
  const url = new URL(a.url);
  const opts = {
    method: a.method,
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  };
  if (j.provider === 'ck')
    url.search = new URLSearchParams({
      RequestID: j.ref,
      UserID: env('CLUBKONNECT_USER_ID'),
      APIKey: token,
    });
  else {
    opts.headers.Authorization = a.auth + ' ' + token;
    if (a.method === 'GET') url.pathname += encodeURIComponent(j.ref);
    else opts.body = JSON.stringify({ [a.ref]: j.ref });
  }
  try {
    const res = await transport(url, opts);
    let b = null;
    if (res.status === 200) {
      let size = 0,
        parts = [];
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > 262144) return { http: 200, b: null };
        parts.push(chunk);
      }
      try {
        b = JSON.parse(Buffer.concat(parts).toString());
      } catch {}
    }
    const hint = res.headers.get('retry-after');
    return {
      http: res.status,
      b,
      wait: hint
        ? Math.max(0, Number(hint) || Math.ceil((Date.parse(hint) - Date.now()) / 1000) || 0)
        : 0,
    };
  } catch {
    return { http: 0 };
  }
}
module.exports = {
  registry,
  normalize,
  evidence,
  lookup,
  account,
  route,
  cents,
  phone,
  text,
  clean,
  validRef,
};
