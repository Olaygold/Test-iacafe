'use strict';
// Persist intent BEFORE a sale. This wrapper never retries. A missing journal blocks retail reversal.
const { pool } = require('../../db');
const absent =
  /\b(?:not[ _-]?found|does not exist|no such (?:order|transaction)|unknown (?:reference|transaction)|invalid (?:transaction |request )?(?:reference|id)|no transaction)\b/i;
function missing(b) {
  return absent.test(
    [
      typeof b === 'string' ? b : '',
      b?.message,
      b?.detail,
      b?.error?.message,
      b?.error,
      b?.response,
      b?.api_response,
      b?.code,
      b?.data?.message,
      b?.data?.response,
      b?.status,
      b?.data?.status,
    ].join(' '),
  );
}
function reason(e) {
  const code = String(e?.code || e?.cause?.code || '');
  if (e?.status === 404 || e?.httpStatus === 404 || missing(e) || missing(e?.body)) return 'not_found';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dns_error';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ECONNRESET') return 'connection_reset';
  if (
    e?.isTimeout ||
    e?.name === 'AbortError' ||
    /TIMEOUT|TIMEDOUT|timed? out/i.test(code + ' ' + e?.message)
  )
    return 'timeout';
  return 'transport_error';
}
async function run(origin, kind, ref, provider, fn, cost = null, network = null) {
  const {
    rows: [{ id }],
  } = await pool.query(
    `INSERT INTO cafe_ops.engine_attempts_v3(origin,kind,ref,provider,cost,network) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
    [origin, kind, ref, provider, cost, network],
  );
  let outcome = 'unknown';
  try {
    const v = await fn();
    const b = v?.raw || v?.providerJson || v;
    const state =
      provider === 'VTU 1' && origin === 'api' && ['data', 'cable', 'betting'].includes(kind)
        ? require('./vtu-check')(v, ref)
        : String(v?.finalStatus || v?.status || '').toLowerCase();
    outcome =
      missing(b) || v?.httpStatus === 404 || v?.http === 404
        ? 'not_found'
        : v?.timedOut
          ? 'timeout'
          : ['successful', 'success', 'completed', 'delivered', 'approved'].includes(state)
            ? 'success'
            : ['failed', 'rejected', 'declined'].includes(state)
              ? 'declined'
              : 'pending';
    if (outcome === 'not_found')
      return { ...v, status: 'pending', finalStatus: 'PROCESSING', ambiguous: true, code: 202 };
    return v;
  } catch (e) {
    outcome = reason(e);
    if (outcome === 'not_found')
      throw Object.assign(Error('Provider lookup unresolved'), {
        code: 'UNCONFIRMED',
        shouldRefund: false,
        httpStatus: 503,
        status: 503,
        isTimeout: true,
      });
    throw e;
  } finally {
    try {
      await pool.query(
        'UPDATE cafe_ops.engine_attempts_v3 SET outcome=$1,finished=clock_timestamp() WHERE id=$2',
        [outcome, id],
      );
    } catch {
      console.warn('[Engine] outcome unavailable; no resend');
    }
  }
}
module.exports = { run, reason, missing };
