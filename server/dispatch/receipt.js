'use strict';
// Only machine categories leave this module. Never log raw responses, account balances or vouchers.
const { P } = require('./core');
function caution(b) {
  const words = [
    b?.message,
    b?.msg,
    b?.detail,
    b?.response,
    b?.api_response,
    b?.data?.message,
    b?.data?.response,
    b?.data?.api_response,
  ].join(' ');
  if (/duplicate|already/i.test(words)) return 'duplicate';
  if (/time[ -]?out|timed out|network error|connection/i.test(words)) return 'timeout';
  if (/pending|in progress|queue|processing|requery|wait|retry|try again|uncertain|unknown/i.test(words))
    return 'processing';
  return null;
}
// Fallback for a structured failed order without the two identical English strings
// required by the original single-read rule. This NEVER authorises money on its own.
function paired(x, r, cents, instant = false) {
  const b = r?.b;
  if (
    (instant
      ? !['web', 'api'].includes(x.origin) || !['data', 'airtime'].includes(x.kind)
      : x.origin !== 'api' || x.kind !== 'data') ||
    x.provider !== 'VTU 2' ||
    r?.http !== 200 ||
    !x.ref ||
    b?.['request-id'] !== x.ref ||
    !['fail', 'failed'].includes(b.status) ||
    b.Status !== 'failed'
  )
    return 'receipt_unverified';
  if (caution(b)) return 'mixed_failure';
  if (!(cents(b.amount) > 0)) return 'cost_absent';
  if (x.kind === 'airtime') {
    const face = cents(x.amount),
      price = cents(b.amount);
    if (!(face > 0 && price <= face && price * 100 >= face * 80)) return 'cost_conflict';
    if (
      b.volume ||
      (b.type != null && !/^(airtime|vtu|share & sell)$/i.test(b.type)) ||
      [b.response, b.api_response, b.message, b.msg, b.detail].some((s) => /data|bundle/i.test(s))
    )
      return 'product_conflict';
  } else if (x.amount != null && cents(b.amount) !== cents(x.amount)) return 'cost_conflict';
  if (!P.phone(x.phone) || !x.network || !P.nets.includes(x.network)) return 'order_details';
  const fields = new Set([
    'status',
    'Status',
    'request-id',
    'amount',
    'network',
    'phone',
    'volume',
    'response',
    'api_response',
    'message',
    'msg',
    'detail',
    'old_balance',
    'new_balance',
    'token',
    'reference',
    'request_id',
    'beneficiary',
    'phoneNumber',
    'customer_id',
    'type',
    'success',
    'error',
    'data',
    'date',
    'created_at',
    'updated_at',
    'transaction_id',
    'id',
    'time',
  ]);
  if (
    Object.keys(b).some((k) => !fields.has(k)) ||
    b.token ||
    b.error ||
    b.data != null ||
    (b.success != null && b.success !== false)
  )
    return 'other_evidence';
  if ([b.request_id, b.reference].some((v) => v != null && v !== x.ref)) return 'reference_conflict';
  if (
    [b.phone, b.phoneNumber, b.beneficiary, b.customer_id].some(
      (v) => v != null && P.phone(v) !== P.phone(x.phone),
    )
  )
    return 'phone_conflict';
  if (
    b.network != null &&
    ![x.network, String(P.nets.indexOf(x.network))].includes(String(b.network).trim().toLowerCase())
  )
    return 'network_conflict';
  if (
    x.kind === 'data' &&
    b.type != null &&
    !/^(data|sme|data bundle|gifting|corporate gifting)$/i.test(b.type)
  )
    return 'product_conflict';
  // Support missing copy and ordinary variations; no free-form error, authentication
  // failure, positive delivery, partial or contradictory evidence becomes a credit.
  const messages = [b.response, b.api_response, b.message, b.msg, b.detail].filter(
    (v) => v != null && v !== '',
  );
  if (
    messages.some(
      (v) =>
        typeof v !== 'string' ||
        !/^(?:(?:your |the )?(?:data |data purchase |purchase )?(?:transaction |order |request )?(?:has |was |is )?(?:fail(?:ed|ure)?|declined|rejected|unsuccessful|refunded)(?: and (?:has been )?refunded)?|transaction failed[: .-]+wallet (?:has been )?refunded)[.! ]*$/i.test(
          v.trim(),
        ),
    )
  )
    return 'failure_text_unconfirmed';
  return null;
}
function label(r, reason) {
  if (reason === 'provider_uncertain') return caution(r.b) || 'uncertain';
  if (reason === 'provider_failed_verify_refund') return 'failed';
  return null;
}
module.exports = { paired, caution, label };
