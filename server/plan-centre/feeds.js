'use strict';
const fetch = require('node-fetch');
const crypto = require('node:crypto');
const { providers, nets, need, fail, tidy, key, identity, attributes } = require('./engine');
const env = (k) => String(process.env[k] || '').trim();
function network(v, fast = false) {
  const n = String(v ?? '')
    .trim()
    .toLowerCase();
  if (/^[1-4]$/.test(n)) return fast ? { 1: 1, 2: 4, 3: 2, 4: 3 }[n] : Number(n);
  return { mtn: 1, glo: 2, globacom: 2, '9mobile': 3, etisalat: 3, t2: 3, airtel: 4 }[n];
}
function duration(v) {
  const t = tidy(v, 120, false, 'Validity');
  return /^\d+$/.test(t) ? t + ' day' + (t === '1' ? '' : 's') : t;
}
function naira(value, optional = false) {
  if (value == null || String(value).trim() === '') return optional ? null : '';
  const v = String(value)
    .trim()
    .replace(/^(?:₦|NGN)\s*/i, '');
  // Only strip commas that unambiguously group thousands. Do not round unknown costs.
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) return v.replaceAll(',', '');
  return v;
}
function convert(provider, r, forced) {
  need(r && typeof r === 'object', 'Invalid plan row.');
  const fast = provider === 'VTU 3',
    manual = provider === 'VTU 4';
  const hint = r.network ?? r.network_id;
  const id = network(hint, fast) || (!hint && forced);
  need(id && (!forced || id === forced), 'Unknown or conflicting network.');
  if (r.network && r.network_id != null)
    need(network(r.network_id, fast) === id, 'Network identifiers disagree.');
  const core = identity({ provider, network_id: id, data_plan: r.plan_id ?? r.data_plan });
  const volume = tidy(r.datasize ?? r.volume, 200, false, 'Bundle size'),
    type = tidy(r.type ?? r.data_type, 120, false, 'Category'),
    validity = duration(r.day ?? r.validity);
  const status = String(r.status ?? 'active')
    .trim()
    .toLowerCase();
  need(
    [
      'active',
      'inactive',
      'enabled',
      'disabled',
      'available',
      'unavailable',
      '1',
      '0',
      'true',
      'false',
    ].includes(status),
    'Unknown plan status.',
  );
  return {
    ...core,
    ...attributes({
      name: r.name || `${nets[id]} ${volume} ${type} · ${validity}`,
      data_type: type,
      validity,
      volume,
      provider_price: naira(fast ? r.our_price : manual ? (r.provider_price ?? r.price) : r.price),
      telecom_price: naira(r.telecom_price, true),
    }),
    provider_status: ['inactive', 'disabled', 'unavailable', '0', 'false'].includes(status)
      ? 'Inactive'
      : 'Active',
  };
}
function normalize(provider, source) {
  need(
    Array.isArray(source) && source.length && source.length <= 10000,
    'Empty or oversized feed. No plans changed.',
  );
  const entries = [],
    counts = new Map(),
    errors = [];
  for (const [i, x] of source.entries()) {
    const r = x?.row;
    let id;
    try {
      const n = network(r.network ?? r.network_id, provider === 'VTU 3') || x.forced;
      id = key(identity({ provider, network_id: n, data_plan: r.plan_id ?? r.data_plan }));
      counts.set(id, (counts.get(id) || 0) + 1);
    } catch {}
    try {
      const plan = convert(provider, r, x.forced);
      entries.push({ i, plan });
    } catch (e) {
      errors.push(`Row ${i + 1}: ${e.safe ? e.message : 'Invalid row'}`);
    }
  }
  const plans = [];
  for (const { i, plan } of entries) {
    if (counts.get(key(plan)) > 1) {
      errors.push(`Row ${i + 1}: duplicate network and code. Both entries withheld.`);
      continue;
    }
    plans.push(plan);
  }
  need(plans.length, `No usable offers. ${errors.length} skipped. ${errors.slice(0, 3).join(' ')}`);
  // Keep the original JSON array format. Only sanitised diagnostics, never raw provider responses.
  if (errors.length) plans[0]._report = { skipped: errors.length, examples: errors.slice(0, 12) };
  return plans;
}
async function request(url, auth, body) {
  const u = new URL(url);
  need(
    u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash,
    'Check configured HTTPS base URL.',
  );
  let res;
  try {
    res = await fetch(u.href, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      timeout: 22000,
      size: 5000000,
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    fail('Provider connection failed or timed out.', 502);
  }
  if (!res.ok)
    throw Object.assign(Error(`Provider returned HTTP ${res.status}.`), { safe: 502, http: res.status });
  const json = await res.json().catch(() => null);
  need(
    json &&
      json.success !== false &&
      !['failed', 'error', 'fail'].includes(String(json.status).toLowerCase()),
    'Provider did not confirm a valid catalogue.',
    502,
  );
  const rows = Array.isArray(json) ? json : json.data;
  need(Array.isArray(rows) && rows.length, 'Provider catalogue is empty or not recognised.', 502);
  return rows;
}
async function pull(provider) {
  if (provider === 'VTU 2') {
    const base = (env('A247_BASE') || 'https://247api.com.ng')
        .replace(/\/+$/, '')
        .replace(/\/api$/i, ''),
      secret = env('A247_API_KEY') || env('API_247_API_KEY');
    need(secret, '247API credentials not configured.', 503);
    let rows;
    try {
      rows = await request(base + '/api/data_plans', 'Token ' + secret);
    } catch (e) {
      if (e.http !== 404) throw e;
      rows = await request(base + '/api/data/data_plans', 'Token ' + secret);
    }
    return normalize(
      provider,
      rows.map((row) => ({ row })),
    );
  }
  need(provider === 'VTU 3', 'Use file import for RBS.');
  const configured = env('TWOFAST_BASE') || env('AMAKSUB_BASE');
  const base = (
      !configured || configured.includes('supabase.co') ? 'https://2fast.com.ng/api' : configured
    ).replace(/\/+$/, ''),
    secret =
      env('TWOFAST_API_KEY') ||
      env('AMAKSUB_API_KEY') ||
      env('AMAKSUB_CONTRACT_ID') ||
      env('VTU3_API_KEY');
  need(secret, '2FAST credentials not configured.', 503);
  const chunks = await Promise.all(
    [
      [1, 1],
      [2, 4],
      [3, 2],
    ].map(async ([network, forced]) => {
      const rows = await request(base + '/data-plans', 'Bearer ' + secret, { network, limit: 1000 });
      need(
        rows.length < 1000,
        '2FAST returned the page limit. Preview blocked until pagination is verified.',
      );
      return rows.map((row) => ({ row, forced }));
    }),
  );
  return normalize(provider, chunks.flat());
}
async function refresh(pool, provider, scheduled = false, imported) {
  need(providers.includes(provider), 'Unknown provider.');
  if (provider === 'VTU 4') need(Array.isArray(imported), 'Choose an RBS file.');
  const token = crypto.randomUUID();
  const r = await pool.query(
    `UPDATE cafe_ops.pc_feeds_v1 SET token=$2,lease=now()+interval '3 minutes',attempted=now(),note='Fetching' WHERE provider=$1 AND (lease IS NULL OR lease<now()) AND (attempted IS NULL OR attempted<now()-CASE WHEN $3 THEN interval '5 hours' ELSE interval '10 seconds' END) RETURNING provider`,
    [provider, token, scheduled],
  );
  if (!r.rowCount) {
    if (scheduled) return;
    fail('Fetch busy or too recent. Wait a few seconds.', 409);
  }
  try {
    const plans =
      provider === 'VTU 4'
        ? normalize(
            provider,
            imported.map((row) => ({ row })),
          )
        : await pull(provider);
    const done = await pool.query(
      `UPDATE cafe_ops.pc_feeds_v1 SET payload=$3::jsonb, fetched=now(),note='Ready',lease=NULL,token=NULL WHERE provider=$1 AND token=$2`,
      [provider, token, JSON.stringify(plans)],
    );
    need(done.rowCount, 'Preview replaced. Reload.', 409);
    return plans.length;
  } catch (e) {
    await pool.query(
      'UPDATE cafe_ops.pc_feeds_v1 SET note=$3,lease=NULL,token=NULL WHERE provider=$1 AND token=$2',
      [provider, token, e.safe ? e.message.slice(0, 300) : 'Fetch unsuccessful'],
    );
    throw e;
  }
}
function start(pool) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const p of providers.slice(0, 2)) {
        try {
          await refresh(pool, p, true);
        } catch (e) {
          console.warn('[Plans] Preview fetch failed:', p, e.code || e.safe || 'unknown');
        }
      }
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 30000).unref();
  setInterval(tick, 300000).unref();
}
module.exports = { normalize, convert, pull, refresh, start };
