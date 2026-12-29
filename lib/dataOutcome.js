// HTTP acceptance alone is not proof of delivery. Conflicting or absent evidence stays open.
module.exports = (body, http) => {
  http = body?.[Symbol.for('ia.httpStatus')] ?? http;
  const status = String(body?.status ?? body?.data?.status ?? '')
    .trim()
    .toLowerCase();
  if (body?.data?.status != null && String(body.data.status).trim().toLowerCase() !== status)
    return 'PROCESSING';
  if (
    !http ||
    http >= 500 ||
    [102, 202, 408, 409].includes(Number(http)) ||
    [102, 202, 408, 409].includes(Number(body?.code))
  )
    return 'PROCESSING';
  if (
    http >= 200 &&
    http < 300 &&
    body?.success !== false &&
    /^(success|successful|completed|delivered)$/.test(status)
  )
    return 'SUCCESS';
  if (body?.success !== true && /^(failed|declined|rejected|refunded|cancelled)$/.test(status))
    return 'FAILED';
  return 'PROCESSING';
};
