'use strict';
// Route permissions are explicit: never infer a merchant from a service name or a token.
const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const read = (name) => (process.env[name] || '').split(',').map((x) => x.trim());
function enabled(provider, profile) {
  const finance = require('./finance');
  if (finance.pinned()) return finance.owns(provider, profile);
  if (process.env.IA_SETTLEMENT !== 'pilot' || process.env.IA_SINGLE_WRITER !== 'verified') return false;
  if (profile === 'budget')
    return ['247', 'fast'].includes(provider) && read('IA_DATA_ROUTES').includes(provider);
  return read('IA_SERVICE_ROUTES').includes(profile + ':' + provider);
}
const refunds = (provider) => process.env[`IA_${provider.toUpperCase()}_REFUNDS`] === 'verified';
// No live absence response is preconfigured. A provider must confirm a *final* negative
// response template and finality window. Bind it to the account, exact HTTP 200 body,
// service and provider echo. A generic HTTP error, substring or missing echo is never final.
function absence(job, http, body) {
  if (
    !job.bound?.dispatch_returned ||
    !job.ref ||
    http !== 200 ||
    !['247', 'fast', 'vtu'].includes(job.provider)
  )
    return null;
  try {
    const cfg = JSON.parse(process.env.IA_FINAL_ABSENCE || '{}')[job.provider]?.[job.service];
    if (
      !cfg ||
      cfg.account !== job.bound.account ||
      !cfg.account ||
      !Number.isSafeInteger(cfg.minutes) ||
      cfg.minutes < 60 ||
      cfg.minutes > 43200
    )
      return null;
    const echo = (b) =>
      job.provider === '247'
        ? b?.['request-id']
        : job.provider === 'fast'
          ? b?.data?.reference
          : b?.data?.request_id;
    if (echo(cfg.body) !== '$REF' || echo(body) !== job.ref) return null;
    const expected = JSON.parse(JSON.stringify(cfg.body), (k, v) => (v === '$REF' ? job.ref : v));
    if (!isDeepStrictEqual(body, expected)) return null;
    for (const k of [
      body.request_id,
      body.reference,
      body['request-id'],
      body.data?.reference,
      body.data?.request_id,
      body.data?.['request-id'],
    ])
      if (k != null && k !== job.ref) return null;
    const d = body.data || {};
    if (
      body.success ||
      d.success ||
      body.token ||
      d.token ||
      body.delivered ||
      d.delivered ||
      body.pending ||
      d.pending ||
      body.processing ||
      d.processing
    )
      return null;
    const signals = JSON.stringify(cfg.body).replaceAll('$REF', '');
    if (
      !/transaction (?:was )?not found|transaction does not exist/i.test(signals) ||
      /success|process|pending|server|timeout|try again|network error|auth|permission|invalid|revers|refund|deliver|gifted|duplicate|unavailable|uncertain|cancel|partial|complete|maintenance|dispute|laplace|rate.limit|insufficient|credential/i.test(
        signals,
      )
    )
      return null;
    return {
      minutes: cfg.minutes,
      version: createHash('sha256').update(JSON.stringify(cfg)).digest('hex'),
    };
  } catch {
    return null;
  }
}
module.exports = { enabled, refunds, absence };
