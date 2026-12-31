'use strict';
module.exports = (b, ref, qty) => {
  const list = (x) =>
      String(x ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    pins = list(b?.pin),
    serials = list(b?.serial);
  if (
    !b ||
    b.error ||
    b.success === false ||
    [102, 202, 408, 409, 429].includes(+b.code) ||
    Number(b.code) >= 400 ||
    /pending|processing|failed|duplicate|timeout|refund/i.test(b.message || '')
  )
    return false;
  if ([b['request-id'], b.request_id, b.reference, b.data?.reference].some((x) => x != null && x !== ref))
    return false;
  const states = [b.status, b.Status, b.data?.status, b.data?.Status].filter((v) => v != null);
  return (
    !!states.length &&
    states.every((v) => /^(success|successful|completed|delivered)$/i.test(String(v).trim())) &&
    Number(qty) > 0 &&
    Number(b.quantity ?? qty) === Number(qty) &&
    pins.length === Number(qty) &&
    new Set(pins).size === pins.length &&
    pins.every((v) => /^\d{8,24}$/.test(v.replace(/[ -]/g, ''))) &&
    serials.length === pins.length &&
    new Set(serials).size === pins.length
  );
};
