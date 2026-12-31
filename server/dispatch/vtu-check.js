'use strict';
// A success envelope can just mean the lookup ran. Never turn lookup failures into refunds.
module.exports = (b, ref) => {
  const d = b?.data || {};
  if (
    !ref ||
    d.request_id !== ref ||
    (b.request_id != null && b.request_id !== ref) ||
    require('./attempt').missing(b) ||
    b.error ||
    d.error ||
    b.success === false ||
    d.success === false ||
    Number(b.code) >= 400 ||
    [102, 202].includes(+b.code)
  )
    return 'pending';
  if (
    [b.status, d.Status, b.Status, d.status]
      .filter((x) => x != null)
      .some(
        (x) =>
          !['success', 'completed', 'successful', 'approved', 'delivered', 'completed-api'].includes(
            String(x).toLowerCase(),
          ),
      )
  )
    return 'pending';
  if (
    !d.status ||
    /fail|pending|refund|revers|queue|timeout|duplicate|declin|reject|not |unsuccess|error|process/i.test(
      [b.message, d.message, b.response, d.response].join(' '),
    )
  )
    return 'pending';
  return 'success';
};
