'use strict';
// A 2xx response or success envelope is not proof that a vend succeeded.
module.exports = function direct(b, reference, phone) {
  if (require('./attempt').missing(b)) return 'pending';
  const d = b?.data || {},
    fields = [b?.status, b?.Status, d.status, d.Status]
      .filter((v) => v != null)
      .map((x) => String(x).trim().toLowerCase());
  const refs = [
    b?.reference,
    b?.['request-id'],
    b?.request_id,
    d.reference,
    d['request-id'],
    d.request_id,
  ].filter((x) => x != null);
  const norm = (x) =>
    String(x)
      .replace(/\s/g, '')
      .replace(/^\+?234/, '0');
  const numbers = [b?.phone, d.phone, b?.beneficiary, d.beneficiary, b?.phoneNumber, d.phoneNumber].filter(
    (x) => x != null,
  );
  const message = [b?.response, b?.api_response, b?.message, d.message, d.response].join(' ');
  if (
    !fields.length ||
    refs.some((x) => String(x) !== reference) ||
    numbers.some((x) => norm(x) !== norm(phone)) ||
    [102, 202, 408, 409, 429].includes(Number(b?.code)) ||
    /duplicate|already|pending|queued|processing|timeout|timed out|requery|unknown|in progress/i.test(message)
  )
    return 'pending';
  if (
    fields.every((x) => ['declined', 'failed', 'rejected'].includes(x)) &&
    !/success|deliver|gifted|completed/i.test(message) &&
    b?.success !== true &&
    d.success !== true
  )
    return 'failed';
  if (
    b?.error ||
    d.error ||
    b?.success === false ||
    d.success === false ||
    +b?.code >= 400 ||
    /fail|reject|insufficient|not\b|unsuccess|refund|error|revers/i.test(message) ||
    !fields.every((x) =>
      ['success', 'successful', 'completed', 'delivered', 'approved', 'done', 'ok'].includes(x),
    )
  )
    return 'pending';
  if (
    fields.length === 1 &&
    fields[0] === 'success' &&
    !/\b(gifted|delivered|successful|completed|sent)\b/i.test(message)
  )
    return 'pending';
  return 'success';
};
